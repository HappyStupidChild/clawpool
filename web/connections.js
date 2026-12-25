'use strict';

// A rejected attempt may come from another Worker while the incumbent still
// reports normally. Keep its version, timings and outcome separate.
let connectionSession=null;
function resetConnections(){
  connectionSession?.dispose();
  connectionSession=null;
  if(!pool)outageViews.clear();
}
const connectionFilters={
  all:'全部设备',rejected:'近期拒绝',missing:'未报到',offline:'离线',different:'版本不同',unknown:'版本未知'
};
const connectionCodes={
  instance_busy:['实例冲突','请确认旧 Worker 已退出。停止上报超过 20 秒后，新实例才能接入。新实例会自动重试。'],
  fingerprint_changed:['设备指纹变化','请核对设备与原登记的绑定。确认是更换设备后，请管理员另行登记新 ID。'],
  device_duplicate:['设备重复登记','请核对这台 Mac 已绑定的节点 ID。不要为同一台 Mac 启动多个 Worker。'],
  protocol_old:['协议版本不兼容','请在原机核对 Worker 版本，使用配套安装包并保留原登记配置。'],
  agent_mismatch:['智能体清单不符','请在原机核对 OpenClaw 智能体清单与 Worker 的授权范围。'],
  receipt_mismatch:['运维回执不符','请核对运维记录与本机执行结果，查清前避免重复发起操作。'],
  mock_mismatch:['运行环境不符','请确认使用了正确的调度器和 Worker 入口。模拟设备与正式设备分开运行。'],
  invalid_report:['心跳格式异常','请核对 Worker 版本与本机配置，检查执行机窗口的提示。']
};
function connectionEntry(id){
  if(!canOperate()||(id&&!executionId(id)))return '';
  const count=pool.workerConnections?.filter(r=>(!id||r.id===id)&&r.recoveredAt===null).length;
  return `<a id="cn${id?'Node':'Nodes'}" href="#connections${id?'/'+encodeURIComponent(id):''}" class="${id?'exLink':'adLink'}">
    ${icon('events')}接入诊断${count?'<span class="cnCount">'+(id?'待核对':count)+'</span>':''}</a>`;
}
// Use exactly the registered population used by the connection table.
// A recovery placeholder cannot supply a current device identity.
function connectionRoster(){
  const registered=canOperate()&&Array.isArray(pool.registeredNodes);
  const known=new Map(pool.nodes.map(n=>[n.id,n]));
  const ids=registered?pool.registeredNodes:[...known.keys()];
  const reported=ids.map(id=>known.get(id)).filter(n=>n?.lastSeen);
  return {ids,known,reported,registered,missing:registered?ids.length-reported.length:0};
}
function connectionStatTitle(label){
  if(!canOperate())return '';
  const capacity=label==='可用并发';
  if(!capacity&&label!=='在线节点')return '';
  const href=capacity?'#connections/?state=capacity':'#connections';
  return `<a class="cnStat" id="cn${capacity?'Capacity':'Online'}Overview" href="${href}"
    aria-label="${label}，查看${capacity?'接单':'接入'}诊断">${label}${icon('next')}</a>`;
}
const capacityFilters={
  all:'全部设备',missing:'未报到',offline:'离线',held:'暂停维护',
  unhealthy:'未就绪',busy:'并发已满',ready:'可接单',unverified:'待确认'
};
function connectionMetrics(filters){
  return Object.entries(filters).map(([state,label])=>
    `<button type="button" data-state="${state}" aria-pressed="false"><span>${label}</span><strong>—</strong></button>`).join('');
}
// Use the same direct, non-desktop assessment as dispatch preview. A Mac's
// other agents may have room even while this specific member is full.
function connectionCapacity(n,agent,knownMember){
  const host=nodeFilter.capacity(n);
  if(!agent)return host;
  const member=knownMember??machineAgent(n,agent),dispatch=member?.dispatch;
  const result={...host,host,member,agent,free:0,limited:false};
  if(host.room===null)return result;
  const unknown={...result,state:'unverified'};
  if(!dispatch||!Number.isSafeInteger(dispatch.freeSlots)||dispatch.freeSlots<0)return unknown;
  if(dispatch.availability==='unavailable'&&dispatch.freeSlots===0)
    return {...result,state:member.policy?.paused?'held':'unhealthy'};
  const cap=member.policy?.limit;
  if(member.policy?.paused!==false||cap!==null&&(!Number.isSafeInteger(cap)||cap<1||cap>64))return unknown;
  const limit=Math.min(n.slots,cap??n.slots);
  const active=member.active,free=dispatch.freeSlots;
  if(!n.agents.includes(agent)||
    !Number.isSafeInteger(active)||active<0||active>n.active||free>host.free||
    dispatch.availability!==(free?'ready':'busy')||free!==Math.max(0,Math.min(host.room,limit-active)))return unknown;
  return {...result,state:dispatch.availability,free,limited:free<host.room,active,limit};
}
function capacityAdvice(row){
  const {node:n,capacity:{state,room,limited,free,member,agent}}=row;
  if(state==='missing'||state==='offline')return connectionAdvice(row);
  if(state==='unverified')return '缺少可信的并发数据。请核对控制端版本并刷新。';
  if(agent){
    if(state==='ready')return limited?'受成员上限约束，当前最多再接 '+free+' 个普通任务。':'本成员可以使用当前全部共享空位。';
    const d=member?.dispatch;
    if(d?.reason&&d.availability!=='ready')return [d.reason,d.action].filter(Boolean).join('。')+'。';
  }
  if(state==='held')return n.maintenance?'正在维护。请核对运维记录，确认结果后再恢复接单。':'已暂停接单。请核对暂停原因与在途任务。';
  if(state==='unhealthy'){
    if(n.delivery?.blocked)return n.delivery.fault?'回传队列异常。请先核对执行机的本地存储和回传记录。':'正在补传原结果。请等待回传完成。';
    if(!n.machine)return '未上报 OpenClaw 状态。请检查执行端版本与配置。';
    const reasons=(n.machine.agents||[]).map(a=>a.dispatch).filter(d=>d?.availability==='unavailable');
    const probe=reasons[0];
    if(reasons.some(d=>d.reason!==probe.reason))
      return '多个智能体因不同原因无法接单。请分别核对派单范围、暂停状态与策略。';
    if(probe&&probe.reason&&probe.action)return probe.reason+'。'+probe.action+'。';
    if(!n.machine.gateway)return '网关未就绪。请在原机检查 OpenClaw Gateway。';
    return !n.agents.length?'没有获准接单的智能体。请检查成员暂停状态与派单范围。':'请核对 OpenClaw 探测时间和智能体清单。';
  }
  if(limited)return '整机还剩 '+room+' 个空位，按智能体上限可再接 '+free+' 个。请核对可用成员及其并发设置。';
  if(state==='busy')return '整机并发已满。请等待在途任务释放位置，或核对设备和资源池上限。';
  return '整机可再接 '+free+' 个普通任务。指定岗位或技能时，请另做派单预检。';
}
function capacityRow(row){
  const {node:n,id,capacity:{state,free,limited,agent,member,active,limit,host}}=row;
  const label=[n?.name,n?.department,n?.group].filter(Boolean).join(' · ');
  const live=n?.online;
  const slots=agent?(limit?'成员占用 '+active+' / '+limit:''):
    live&&state!=='unverified'?'执行中 '+n.active+' / 上限 '+n.slots:'';
  const agents=agent?(host.room===null?'':'整机可接 '+host.free):
    live?'派单范围 '+n.agents.length+' 个智能体':'';
  const reason=state==='held'?(n.maintenance?'维护中':'已暂停'):capacityFilters[state];
  const members=agent?!!member:live&&(limited||state==='busy'||state==='ready'||!n.agents.length);
  const href=member?agentRoute(n,agent):'#nodes/'+encodeURIComponent(id)+(members?'/agents':'');
  return `<article class="cnRow cnSlotRow" data-id="${esc(id)}" data-capacity="${state}" data-limited="${limited}">
    <div class="cnIdentity"><strong>${esc(id)}</strong>${label?'<small>'+esc(label)+'</small>':''}</div>
    <div class="cnPulse"><span class="cnStatus"><i class="dot"></i>${reason}</span>
      <small>${n?esc(date(n.lastSeen)):'尚无心跳'}</small></div>
    <div class="cnWorker"><b>${agent?'成员可接':'可用并发'} ${state==='unverified'?'—':free}</b>
      <small>${esc(slots)}</small><small>${esc(agents)}</small></div>
    <div class="cnAdvice">${limited?'<b class="cnCapFlag">受智能体上限影响</b>':''}
      <p class="cnHint">${esc(capacityAdvice(row))}</p></div>
    ${n?`<a class="cnDevice" href="${href}">${members?'智能体':'设备详情'} ${icon('next')}</a>`:''}
  </article>`;
}

function connectionLayout(scope){
  return `<div class="cnTop">
      <a id="cnBack" href="#nodes${scope?'/'+scope:''}">${icon('next')}返回${scope?'设备详情':'节点管理'}</a>
      <a id="cnOutages" href="#connections/?state=outages">${icon('clock')}离线巡检</a>
      <span id="cnController"></span>
    </div>
    <p id="cnStale" role="status" hidden></p>
    <div id="cnLive">
      ${scope?`<div class="cnScope"><b>当前设备 · ${esc(scope)}</b><a id="cnAll" href="#connections">查看全部设备 ${icon('next')}</a></div>`:''}
      <div class="panel cnPanel">
        <div class="cnChoice">
          <div id="cnMode" role="group" aria-label="诊断视图">
            <button type="button" id="cnHealth">接入状态</button>
            <button type="button" id="cnCapacity">接单诊断</button>
          </div>
          <label id="cnAgentFilter" hidden>指定智能体<select id="cnAgent" autocomplete="off"></select></label>
        </div>
        <div class="cnFind">
          <label>${icon('searchIcon')}<input id="cnQ" type="search" placeholder="设备、部门或版本" autocomplete="off"
            spellcheck="false" autocapitalize="off" maxlength="120" aria-label="搜索节点 ID、名称、部门、资源池或 Worker 版本"></label>
          <button class="simple" type="button" id="cnReset">重置</button>
          <details id="cnGuide">
            <summary>如何排查</summary>
            <p>签发接入码后，设备完成登记才会出现在这里。若已登记但未报到，请核对本机 Worker 的启动提示、入口地址、证书和网络。</p>
            <p>控制端仅在内存中记录通过身份验证后被拒的心跳。各设备仅保留最近一组，最后一次拒绝满 30 分钟或控制端重启后清除。同一实例因相同原因连续被拒时累计次数。恢复心跳或间隔超过 30 秒后，重新计数。</p>
            <p>在线状态、版本和网关取自最近一次被接受的心跳。版本筛选仅比较已报到的 Worker 与控制端，搜索还包括被拒实例上报的版本。拒绝记录可能来自另一实例。仅在同一实例再次通过心跳后标为已恢复，能否接单还需在「投产检查」中核对。</p>
          </details>
        </div>
        <div id="cnSummary" role="group"></div>
        <div id="cnSlots" hidden>
          <div><b id="cnSlotTotal" role="status"></b><button type="button" id="cnLimited" aria-pressed="false"></button></div>
          <p id="cnSlotNote"></p>
        </div>
        <p id="cnNotice" hidden></p>
      </div>
      <div id="cnCaption">
        <h2 tabindex="-1"><span>接入明细</span> <small id="cnTotal" role="status"></small></h2>
        <label id="cnRecoveryFilter" hidden>恢复情况<select id="cnRecovery">
          <option value="">全部</option><option value="unconfirmed">恢复未确认</option><option value="recovered">同一实例已恢复</option>
        </select></label>
        <small id="cnRetention">拒绝记录保留 30 分钟，控制端重启清空。</small>
      </div>
      <div id="cnRows"></div>
      <div class="cnPager" hidden>
        <small id="cnNumber"></small>
        <div><button id="cnPrev" type="button">上一页</button><button id="cnNext" type="button">下一页</button></div>
      </div>
    </div>`;
}

function connectionInfo(id,node,attempt){
  // A newly restored registration can still have a paused, lastSeen=0
  // placeholder. There is no current heartbeat to compare against.
  const missing=!node?.lastSeen;
  if(missing)node=null;
  const offline=!missing&&!node.online;
  const version=missing?null:node.workerVersion;
  const unknown=!missing&&(!version||!pool.controllerVersion);
  const different=!missing&&!unknown&&version!==pool.controllerVersion;
  const rejected=!!attempt;
  const rank=rejected?(attempt.recoveredAt===null?0:1):missing?2:offline?3:different?4:unknown?5:6;
  return {id,node,version,attempt,rank,all:true,missing,offline,different,unknown,rejected};
}
function connectionAdvice(row){
  const {node,missing,offline,different,unknown}=row;
  if(missing)return '等待首次心跳。请在原机检查 Worker 是否已启动，核对接入地址与网络。';
  if(offline)return '请核对设备电源、网络与 Worker 进程，恢复后检查心跳时间。';
  if(node.machine?.gateway!==true)return '请在原机检查 OpenClaw 网关，并核对设备信息是否已更新。';
  if(unknown)return '请核对两端的实际版本，必要时更新配套安装包。';
  if(different)return nodeFilter.compareWorker(node.workerVersion,pool.controllerVersion)===1?
    'Worker 高于调度端。请核对调度端发布版本，勿降级执行机。':
    '在「版本与升级」核对已验签 Worker 包。以设备心跳确认实际运行版本。';
  if(node.maintenance)return '设备正在维护，请核对运维记录。';
  if(node.paused)return '已暂停接单，请核对维护计划。';
  if(!node.ready)return '设备未就绪，请在详情中核对智能体授权、资源与回传队列。';
  return '已收到心跳，请通过投产检查核实接单能力。';
}
function connectionTime(at){
  return esc(new Date(at).toDateString()===new Date(pool.now).toDateString()?clock(at):date(at));
}
function connectionRejection(row){
  const {attempt:r}=row;
  const known=Object.hasOwn(connectionCodes,r.code);
  const [cause,suggestion]=known?connectionCodes[r.code]:['心跳被拒','请检查执行机窗口的提示。'];
  const recovered=r.recoveredAt!==null;
  const busy=r.code==='instance_busy';
  const persistent=busy&&r.lastAt-r.firstAt>=20000;
  const earliest=busy&&!recovered&&r.retryAt>pool.now?
    `预计最早 ${connectionTime(Math.ceil(r.retryAt/1000)*1000)} 接入，旧实例继续上报则顺延。`:'';
  const advice=recovered?connectionAdvice(row):persistent?
    '已持续至少 20 秒。请检查有无重复启动的 Worker，并核对节点 ID。':suggestion;
  return `<div class="cnCause">
      <b>${cause}</b><span class="cnOutcome">${recovered?'同一实例已恢复':'恢复未确认'}</span>
    </div>
    <small>被拒实例上报 ${esc(r.version||'版本未知')} · ${r.count>1?connectionTime(r.firstAt)+' 至 ':''}${connectionTime(r.lastAt)} · ${esc(r.count)} 次${recovered?' · '+connectionTime(r.recoveredAt)+' 恢复':''}</small>
    <p class="cnHint">${advice}${earliest}</p>`;
}
function connectionRow(row){
  const {node:n,id,missing,offline,attempt:r,different,version}=row;
  const label=[n?.name,n?.department,n?.group].filter(Boolean).join(' · ');
  const code=r&&Object.hasOwn(connectionCodes,r.code)?r.code:'unknown';
  const outcome=r?`data-code="${code}" data-recovered="${r.recoveredAt!==null}"`:'';
  const status=missing?'未报到':offline?'离线':'在线';
  const gateway=missing||!n.machine?'未上报':n.machine.gateway?'可用':'未确认';
  const versionNote=missing?'—':different?esc(nodeFilter.workerStatus(version,pool.controllerVersion,pool.workerReleaseVersion)):row.unknown?'版本未知':'与控制端一致';
  return `<article class="cnRow" data-id="${esc(id)}" ${outcome}>
      <div class="cnIdentity"><strong>${esc(id)}</strong>${label?'<small>'+esc(label)+'</small>':''}</div>
      <div class="cnPulse">
        <span class="cnStatus ${missing?'cnMissing':offline?'cnOffline':'cnOnline'}"><i class="dot"></i>${status}</span>
        <small>${missing?'尚无心跳':esc(date(n.lastSeen))}</small>
      </div>
      <div class="cnWorker">
        <span>Worker ${esc(version||'未上报')}</span>
        ${missing?'':`<small class="${different?'cnDiff':''}">${versionNote}</small>`}
        <small>${offline?'上次':''}网关 ${gateway}</small>
      </div>
      <div class="cnAdvice">${r?connectionRejection(row):'<p class="cnHint">'+connectionAdvice(row)+'</p>'}</div>
      ${n?`<a class="cnDevice" href="#nodes/${encodeURIComponent(id)}">设备详情 ${icon('next')}</a>`:''}
    </article>`;
}

function renderConnections(){
  if(!canOperate())return resetConnections();
  if(connectionSession)return connectionSession.sync();
  const host=$('#content'),root=document.createElement('div');
  views.delete(host);
  root.id='cnPage';
  host.replaceChildren(root);
  const path=location.hash;
  if(path==='#connections/?state=outages'||path==='#connections/?state=repeated')return renderOutages(root);
  const unconfirmed=path==='#connections/?state=unconfirmed';
  const preset=unconfirmed||path==='#connections/?state=rejected'?'rejected':
    path==='#connections/?state=missing'?'missing':'all';
  let capacity=path==='#connections/?state=capacity',limited=false,filters;
  const shortcut=preset!=='all'||capacity;
  const scope=shortcut?'':path.split('/')[1]||'';
  if(!shortcut&&path!=='#connections'&&path!=='#connections/'&&
    !(path==='#connections/'+scope&&executionId(scope))){
    // Don't leave malformed or credential-like fragments in browser history.
    // Keep the notice on screen until explicit navigation, even across polls.
    history.replaceState(null,'','#connections/');
    connectionSession={sync(){},offline(){},dispose:()=>root.remove()};
    root.innerHTML=empty('接入诊断链接无效。<a href="#connections">查看全部设备</a>');
    return;
  }
  root.innerHTML=connectionLayout(scope);
  const get=s=>root.querySelector(s);
  const search=get('#cnQ'),table=get('#cnRows'),summary=get('#cnSummary'),notice=get('#cnNotice');
  const live=get('#cnLive'),stale=get('#cnStale'),controller=get('#cnController');
  const recovery=get('#cnRecovery'),picker=get('#cnAgent');
  const events=new AbortController();
  let state=preset,current=1,old=null,agent='';
  if(unconfirmed)recovery.value='unconfirmed';
  connectionSession={sync,offline,dispose(){
    events.abort();root.remove();
    if(!pool&&location.hash.startsWith('#connections/'))history.replaceState(null,'','#connections');
  }};
  function offline(){
    old=pool;
    live.hidden=true;
    table.replaceChildren();
    views.delete(table);
    for(const counter of summary.querySelectorAll('strong'))counter.textContent='—';
    get('#cnTotal').textContent='';
    controller.textContent='';
    get('#cnLimited').textContent=get('#cnSlotTotal').textContent=get('#cnSlotNote').textContent='';
    picker.replaceChildren();
    stale.hidden=false;
    stale.textContent='等待重新同步。请恢复网络连接后再核对接入状态。';
  }
  function filter(next='all'){
    if(!scope&&!capacity&&location.hash.includes('/?state=')&&
      (next!==preset||unconfirmed&&recovery.value!=='unconfirmed'))history.replaceState(null,'','#connections');
    state=next;
    current=1;
    sync();
  }
  function selectMode(useCapacity,initial=false){
    if(!initial&&capacity===useCapacity)return;
    capacity=useCapacity;
    filters=capacity?capacityFilters:connectionFilters;
    if(!initial){
      current=1;state='all';limited=false;agent='';
      if(!scope)history.replaceState(null,'',capacity?'#connections/?state=capacity':'#connections');
    }
    get('#cnHealth').setAttribute('aria-pressed',String(!capacity));
    get('#cnCapacity').setAttribute('aria-pressed',String(capacity));
    summary.innerHTML=connectionMetrics(filters);
    summary.classList.toggle('cnByCapacity',capacity);
    summary.setAttribute('aria-label',capacity?'按接单情况筛选':'按接入情况筛选');
    get('#cnSlots').hidden=!capacity;
    get('#cnAgentFilter').hidden=!capacity;
    get('#cnCaption h2 span').textContent=capacity?'接单明细':'接入明细';
    search.placeholder=capacity?'设备、部门或智能体':'设备、部门或版本';
    search.setAttribute('aria-label',capacity?'搜索节点 ID、名称、部门、资源池、派单范围内的智能体 ID 或 Worker 版本':
      '搜索节点 ID、名称、部门、资源池或 Worker 版本');
    sync();
  }
  function sync(){
    if(document.hidden||!$('#warning').hidden||pool===old)return offline();
    old=null;
    stale.hidden=true;
    live.hidden=false;
    controller.textContent='控制端 '+(pool.controllerVersion||'版本未知');
    const reports=Array.isArray(pool.workerConnections);
    const {registered:roster,known,ids}=connectionRoster();
    const attempts=new Map((pool.workerConnections||[]).map(r=>[r.id,r]));
    const q=search.value.trim().toLowerCase();
    const scopeIds=scope?ids.filter(id=>id===scope):ids;
    const choices=new Set();
    const rows=scopeIds.map(id=>connectionInfo(id,known.get(id),attempts.get(id))).filter(row=>{
      const n=row.node;
      if(capacity){
        // Include installed agents excluded by policy so their reason is
        // visible. A recovery placeholder has no accepted report yet.
        const members=n?.machine?.agents?.map(a=>a.id)??n?.reportedAgents??n?.agents??[];
        for(const id of members)choices.add(id);
        if(agent&&!members.includes(agent))return false;
      }
      return !q||[row.id,n?.name,n?.department,n?.group,row.version,
        ...(capacity?(agent?[agent]:n?.agents||[]):[row.attempt?.version])].join(' ').toLowerCase().includes(q);
    });
    const gone=!!agent&&!choices.has(agent);
    if(capacity){
      update(picker,option('','整机共享并发')+[...choices].sort().map(id=>option(id,id)).join('')+
        (gone?option(agent,agent+'（不再上报）'):''));
      if(picker.value!==agent)picker.value=agent;
      for(const row of rows)row.capacity=connectionCapacity(row.node,agent);
    }
    const warnings=[];
    if(!reports&&!capacity)warnings.push('控制端未提供拒绝记录，请核对版本。');
    if(!roster)warnings.push('控制端未提供登记清单，仅显示有历史记录的设备。');
    notice.hidden=!warnings.length;
    notice.textContent=warnings.join('');
    for(const key of Object.keys(filters)){
      const button=get('[data-state="'+key+'"]');
      button.disabled=(key==='rejected'&&!reports)||(key==='missing'&&!roster);
      if(button.disabled&&key===state)state='all';
    }
    const includes=(row,key)=>key==='all'||(capacity?row.capacity.state===key:row[key]);
    const subset=limited?rows.filter(row=>row.capacity.limited):rows;
    for(const button of summary.children){
      const key=button.dataset.state;
      button.setAttribute('aria-pressed',String(key===state));
      button.querySelector('strong').textContent=button.disabled?'—':String(subset.filter(row=>includes(row,key)).length);
    }
    if(state!=='rejected')recovery.value='';
    get('#cnRecoveryFilter').hidden=state!=='rejected';
    get('#cnRetention').hidden=capacity||state==='rejected'||!reports;
    const matches=subset.filter(row=>includes(row,state)&&(!recovery.value||
      (recovery.value==='recovered')===(row.attempt.recoveredAt!==null)));
    if(capacity){
      const rank={unhealthy:0,unverified:1,missing:2,offline:3,held:4,busy:5,ready:6};
      matches.sort((a,b)=>rank[a.capacity.state]-rank[b.capacity.state]||
        Number(b.capacity.limited)-Number(a.capacity.limited)||a.id.localeCompare(b.id));
      const free=matches.reduce((sum,row)=>sum+row.capacity.free,0);
      const pending=matches.filter(row=>row.capacity.state==='unverified').length;
      const label=agent?agent+' 可接':'已确认空闲并发';
      const confirmed=agent&&pending&&pending===matches.length?'—':free;
      const totalLabel=label+' '+confirmed+(pending?' · '+pending+' 台待确认':'');
      if(get('#cnSlotTotal').textContent!==totalLabel)get('#cnSlotTotal').textContent=totalLabel;
      get('#cnSlotNote').textContent=agent?
        '仅统计上报该智能体的设备。普通任务共用本机并发，派单前请核对技能和权限。':
        '统计所有匹配页的整机共享空位。要查看某个成员的可用并发，请选择「指定智能体」。';
      const toggle=get('#cnLimited'),total=rows.filter(row=>row.capacity.limited).length;
      toggle.setAttribute('aria-pressed',String(limited));
      toggle.textContent=limited?'取消上限筛选':'智能体上限影响 '+total+' 台';
    }else matches.sort((a,b)=>a.rank-b.rank||a.id.localeCompare(b.id));
    const pages=Math.ceil(matches.length/20);
    current=Math.max(1,Math.min(current,pages));
    const message=gone?'当前没有设备上报该智能体，请核对设备清单或重置筛选。':!scopeIds.length?
      scope?'当前清单中找不到该设备，请核对节点 ID。':'暂无登记设备。请先在「节点管理」接入设备，完成登记后回到这里。':
      '没有匹配的设备。请重置筛选后再试。';
    const focused=table.contains(document.activeElement)&&document.activeElement.closest('.cnRow')?.dataset.id;
    const head=capacity?'<span>接单状态 / 心跳</span><span>并发与成员</span><span>判断依据与建议</span>':
      '<span>最近接受的心跳</span><span>上报版本与网关</span><span>接入记录与建议</span>';
    update(table,!matches.length?empty(message):`<div class="panel cnTable">
      <div class="cnHead"><span>节点 ID / 归属</span>${head}</div>
      ${matches.slice((current-1)*20,current*20).map(capacity?capacityRow:connectionRow).join('')}
    </div>`);
    if(focused&&document.activeElement===document.body)
      get('.cnRow[data-id="'+focused+'"] .cnDevice')?.focus({preventScroll:true});
    const count=get('#cnTotal'),text=matches.length+' 台 · '+filters[state]+(limited?' · 上限筛选':'');
    if(count.textContent!==text)count.textContent=text;
    get('.cnPager').hidden=pages<=1;
    get('#cnNumber').textContent=`第 ${current} / ${pages} 页`;
    get('#cnPrev').disabled=current===1;
    get('#cnNext').disabled=current>=pages;
  }
  summary.onclick=e=>{
    const button=e.target.closest('button[data-state]');
    if(button)filter(button.dataset.state===state?'all':button.dataset.state);
  };
  search.oninput=recovery.onchange=()=>filter(state);
  picker.onchange=()=>{agent=picker.value;limited=false;filter();};
  get('#cnReset').onclick=()=>{search.value='';agent='';limited=false;filter();};
  get('#cnHealth').onclick=()=>selectMode(false);
  get('#cnCapacity').onclick=()=>selectMode(true);
  get('#cnLimited').onclick=()=>{
    if(capacity){limited=!limited;filter();}
  };
  function move(delta){
    current+=delta;
    sync();
    get('#cnCaption h2').focus({preventScroll:true});
    get('#cnCaption').scrollIntoView({block:'start'});
  }
  get('#cnPrev').onclick=()=>move(-1);
  get('#cnNext').onclick=()=>move(1);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)offline();},{signal:events.signal});
  window.addEventListener('pagehide',offline,{signal:events.signal});
  selectMode(capacity,true);
}

// Outages are confirmed by the controller. The instantaneous offline flag
// also covers brief gaps and never implies that a recorded outage exists.
const outageViews=new Map();
const outageFilters={all:'涉及设备',active:'持续离线',recovered:'已恢复',repeated:'反复中断'};

function outageRows(){
  const {workerOutages,now}=pool;
  if(!Array.isArray(workerOutages)||!Array.isArray(pool.registeredNodes)||
    !Number.isSafeInteger(now)||now<1||now>8640000000000000)return null;
  const {known,ids}=connectionRoster();
  const allowed=new Set(ids),rows=[];
  for(const record of workerOutages){
    if(!record)return null;
    const {id,lastSeen,detectedAt,recoveredAt,occurrences}=record,n=known.get(id);
    const active=recoveredAt===null;
    // A missing registration or a pre-recovery placeholder cannot supply
    // a valid identity. Avoid showing a reassuring zero on malformed data.
    if(typeof id!=='string'||!executionId(id)||!allowed.delete(id)||!n||
      !Number.isSafeInteger(lastSeen)||lastSeen<1||
      !Number.isSafeInteger(detectedAt)||detectedAt-lastSeen<60000||detectedAt>now||
      !Number.isSafeInteger(occurrences)||occurrences<1||
      !Number.isSafeInteger(n.lastSeen)||n.lastSeen>now||
      (active?n.online||n.lastSeen!==lastSeen||n.paused||n.maintenance:
        !Number.isSafeInteger(recoveredAt)||recoveredAt<detectedAt||recoveredAt>n.lastSeen||
        recoveredAt<=now-86400000))return null;
    const info=record.review;
    const review=!pool.demo&&!active&&occurrences>1&&Number.isSafeInteger(info?.seq)&&info.seq>0&&
      Number.isSafeInteger(info.revision)&&info.revision>=0&&typeof info.acknowledged==='boolean'&&
      Number.isSafeInteger(info.expiresAt)&&info.expiresAt>now&&info.expiresAt<=now+86400000?info:null;
    rows.push({id,n,lastSeen,detectedAt,recoveredAt,occurrences,active,recovered:!active,repeated:occurrences>1,review});
  }
  return rows.sort((a,b)=>Number(b.active)-Number(a.active)||
    (a.active?a.lastSeen-b.lastSeen:b.recoveredAt-a.recoveredAt)||a.id.localeCompare(b.id));
}

function outageRow({id,n,lastSeen,detectedAt,recoveredAt,active,occurrences,repeated,review}){
  const label=[n.name,n.department,n.group].filter(Boolean).join(' · ');
  const capacity=nodeFilter.capacity(n);
  const ability=capacity.state==='ready'?'可接 '+capacity.free+' 单':
    capacity.state==='held'?(n.maintenance?'维护中':'已暂停'):capacityFilters[capacity.state];
  const status=active?'持续离线':n.online?'心跳已恢复':'上次已恢复';
  const confirm=review&&(n.online||review.acknowledged)?
    `<button type="button" class="ouConfirm" data-ou-review="${review.seq}" data-ou-revision="${review.revision}">${review.acknowledged?'撤回确认':'标为已核对'}</button>`:'';
  return `<article class="ouRow" data-id="${esc(id)}" data-active="${active}">
    <div class="ouIdentity"><strong>${esc(id)}</strong>${label?`<small>${esc(label)}</small>`:''}</div>
    <div class="ouState"><span class="cnStatus"><i class="dot"></i>${status}</span>
      <small class="${repeated?'ouRepeat':''}">中断 ${occurrences} 次${review?.acknowledged?' · 已核对':''}</small></div>
    <div class="ouTime"><b>${active?'已无心跳':'心跳间隔'} ${elapsedLabel(recoveredAt??pool.now,lastSeen)}</b>
      <small>中断前 ${connectionTime(lastSeen)} · ${active?'发现':'恢复'} ${connectionTime(recoveredAt??detectedAt)}</small>
      ${review&&!review.acknowledged?`<small>${n.online?'若无新中断，'+connectionTime(review.expiresAt)+' 自动移出待处理':'再次恢复心跳后可核对'}</small>`:''}</div>
    <div class="ouCurrent"><span>当前</span><b>${ability}</b></div>
    <div class="ouActions">${action('outageHistory',id,'中断记录')}${action('impact',id,'任务影响')}
      <a href="#connections/${encodeURIComponent(id)}">接入诊断</a>
      <a href="#nodes/${encodeURIComponent(id)}">设备详情</a>${confirm}</div>
  </article>`;
}

function renderOutages(root){
  $('#title').textContent='离线巡检';
  document.title='离线巡检 · ClawPool';
  root.id='ouPage';
  root.innerHTML=`<div class="cnTop">
      <a class="ouBack" href="#connections">${icon('next')}返回接入诊断</a>
      ${outageNoticesEntry()}
    </div>
    <p id="ouStale" role="status" hidden>等待重新同步。请恢复网络连接后再核对中断记录。</p>
    <div id="ouLive">
      <section class="panel ouPanel">
        <div class="ouHeading"><h2>中断概览</h2>
          <details id="ouGuide"><summary>如何判定</summary>
            <p>距最后一次有效心跳满 <span data-outage-minutes>${esc(pool.outagePolicy?.minutes??2)}</span> 分钟才记新中断。调度器启动后先等待相同时长。未报到、暂停接单或处于运维中的设备不会新增中断记录。</p>
            <p>暂停或运维时暂不显示持续离线的事件。只有再次收到有效心跳才算恢复。心跳间隔从中断前的最后一次心跳算起，时间按本机时区显示。</p>
            <p>每台设备显示最近一次中断。持续离线和近 24 小时恢复记录合计至少两次，计入反复中断。点数字按设备筛选，再点一次取消。请通过接单诊断确认可用并发。</p>
          </details>
        </div>
        <p>持续离线与近 24 小时恢复记录。心跳恢复后仍需核对接单状态。${pool.demo?'':'反复中断的设备恢复在线后，查看任务影响，点「标为已核对」移出本人待处理。新中断会再次提醒。'}</p>
        <div id="ouSummary" role="group" aria-label="按中断状态筛选">${connectionMetrics(outageFilters)}</div>
        <div class="cnFind">
          <label>${icon('searchIcon')}<input id="ouQ" type="search" placeholder="设备、部门或资源池" autocomplete="off"
            spellcheck="false" autocapitalize="off" maxlength="120" aria-label="搜索节点 ID、名称、部门或资源池"></label>
          <button type="button" id="ouReset" class="simple">重置</button>
        </div>
      </section>
      <h2 id="ouCaption" tabindex="-1">设备明细 <small id="ouTotal" role="status"></small></h2>
      <div id="ouRows"></div>
      <div class="cnPager" hidden><small id="ouNumber"></small>
        <div><button id="ouPrev" type="button">上一页</button><button id="ouNext" type="button">下一页</button></div>
      </div>
    </div>`;
  const get=s=>root.querySelector(s);
  const summary=get('#ouSummary'),table=get('#ouRows'),search=get('#ouQ');
  const live=get('#ouLive'),stale=get('#ouStale'),pager=get('.cnPager');
  const events=new AbortController();
  let state=location.hash==='#connections/?state=repeated'?'repeated':'all',current=1,old=null;
  table.onclick=e=>{
    const button=e.target.closest('button[data-ou-review]');
    if(!button||!operationOnline()||!canOperate()||live.hidden)return;
    const id=button.closest('.ouRow').dataset.id;
    const row=outageRows()?.find(r=>r.id===id);
    if(!row?.review||row.review.seq!==Number(button.dataset.ouReview)||row.review.revision!==Number(button.dataset.ouRevision))
      return toast('记录已变化，请重新核对');
    const {seq,revision,acknowledged}=row.review,owner=pool.user.id,auth=activeToken;
    const label=acknowledged?'撤回确认':'标为已核对';
    edit(label,`<p><strong>${esc(id)}</strong> · 近 24 小时中断 ${row.occurrences} 次，最近恢复于 ${connectionTime(row.recoveredAt)}。</p>
      <p>${acknowledged?'这条提醒将重新出现在你的待处理中。':'请先确认任务影响和接单状态。确认后仅从你的待处理中移出本次提醒。仍可在此撤回，新中断会重新提醒。'}</p>
      <p>保留中断记录、其他人的提醒和所有任务告警，不修改设备。</p>`,label,async()=>{
      if(!root.isConnected||!operationOnline()||!canOperate()||pool?.user.id!==owner||auth!==activeToken||auth!==sessionStorage.getItem(tokenKey))
        throw Error('账号或连接已变化，请重新核对');
      await request('nodes/'+encodeURIComponent(id)+'/outages/review',{seq,revision,acknowledged:!acknowledged});
      return acknowledged?'已撤回确认':'已从本人待处理移出';
    });
  };
  const previous=outageViews.get(history.state?.outageKey);
  if(previous&&previous.owner===pool.user.id&&previous.role===role()){
    state=previous.state;
    current=previous.current;
    search.value=previous.q;
  }
  // Only an opaque marker enters history. Searching never makes a request,
  // and returning from a device detail restores the same tab's filters.
  root.addEventListener('click',event=>{
    if(!event.target.closest('a[href^="#"]')||!pool||!canOperate()||
      activeToken!==sessionStorage.getItem(tokenKey))return;
    const outageKey=crypto.getRandomValues(new Uint32Array(4)).join('-');
    const q=invalidHistoryInput(search.value)?'':search.value;
    outageViews.set(outageKey,{owner:pool.user.id,role:role(),state,current,q});
    if(outageViews.size>16)outageViews.delete(outageViews.keys().next().value);
    history.replaceState({outageKey},'',location.hash);
  });
  connectionSession={sync,offline,dispose(){events.abort();root.remove();}};
  function offline(){
    old=pool;
    live.hidden=true;stale.hidden=false;
    table.replaceChildren();
    views.delete(table);
    get('#ouTotal').textContent=get('#ouNumber').textContent='';
    for(const counter of summary.querySelectorAll('strong'))counter.textContent='—';
  }
  function sync(){
    if(document.hidden||!$('#warning').hidden||pool===old)return offline();
    old=null;
    live.hidden=false;stale.hidden=true;
    const rows=outageRows();
    const q=search.value.trim().toLowerCase();
    const subset=(rows||[]).filter(({id,n})=>!q||[id,n.name,n.department,n.group].join(' ').toLowerCase().includes(q));
    const includes=(item,key)=>key==='all'||item[key];
    for(const button of summary.children){
      const key=button.dataset.state;
      button.disabled=!rows;
      button.setAttribute('aria-pressed',String(key===state));
      button.querySelector('strong').textContent=rows?String(subset.filter(row=>includes(row,key)).length):'—';
    }
    const matches=subset.filter(row=>includes(row,state));
    const pages=Math.ceil(matches.length/20);
    current=Math.max(1,Math.min(current,pages));
    const count=get('#ouTotal'),text=rows?matches.length+' 台 · '+outageFilters[state]:'待核对';
    if(count.textContent!==text)count.textContent=text;
    const focused=table.contains(document.activeElement)&&document.activeElement.getAttribute('href');
    const message=!rows?'中断记录缺失或与设备状态不一致。请刷新并核对控制端版本。':
      !rows.length?'当前没有持续离线或近 24 小时恢复的记录。短时离线和未报到设备可在接入诊断中查看。':
      '没有匹配的设备。请更换关键词或重置筛选。';
    update(table,!matches.length?empty(message):`<div class="panel ouTable">
      <div class="ouHeader"><span>设备 / 归属</span><span>最近中断</span><span>心跳时间</span><span>当前接单</span><span>核对</span></div>
      ${matches.slice((current-1)*20,current*20).map(outageRow).join('')}
    </div>`);
    if(focused&&document.activeElement===document.body)
      [...table.querySelectorAll('a')].find(a=>a.hash===focused)?.focus({preventScroll:true});
    pager.hidden=pages<=1;
    get('#ouNumber').textContent=`第 ${current} / ${pages} 页`;
    get('#ouPrev').disabled=current===1;
    get('#ouNext').disabled=current>=pages;
  }
  function filter(next){
    state=next;current=1;sync();
  }
  summary.onclick=e=>{
    const next=e.target.closest('button')?.dataset.state;
    if(next)filter(next===state?'all':next);
  };
  search.oninput=()=>filter(state);
  get('#ouReset').onclick=()=>{search.value='';filter('all');};
  function move(delta){
    current+=delta;sync();
    get('#ouCaption').focus({preventScroll:true});
    get('#ouCaption').scrollIntoView({block:'start'});
  }
  get('#ouPrev').onclick=()=>move(-1);
  get('#ouNext').onclick=()=>move(1);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)offline();},{signal:events.signal});
  window.addEventListener('pagehide',offline,{signal:events.signal});
  sync();
}
