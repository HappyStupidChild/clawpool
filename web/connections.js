'use strict';

// A rejected attempt may come from another Worker while the incumbent still
// reports normally. Keep its version, timings and outcome separate.
let connectionSession=null;
function resetConnections(){
  connectionSession?.dispose();
  connectionSession=null;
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
function connectionLayout(scope){
  const metrics=Object.entries(connectionFilters).map(([state,label])=>
    `<button type="button" data-state="${state}" aria-pressed="false"><span>${label}</span><strong>—</strong></button>`);
  return `<div class="cnTop">
      <a id="cnBack" href="#nodes${scope?'/'+scope:''}">${icon('next')}返回${scope?'设备详情':'节点管理'}</a>
      <span id="cnController"></span>
    </div>
    <p id="cnStale" role="status" hidden></p>
    <div id="cnLive">
      ${scope?`<div class="cnScope"><b>当前设备 · ${esc(scope)}</b><a id="cnAll" href="#connections">查看全部设备 ${icon('next')}</a></div>`:''}
      <div class="panel cnPanel">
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
        <div id="cnSummary" role="group" aria-label="按接入情况筛选">${metrics.join('')}</div>
        <p id="cnNotice" hidden></p>
      </div>
      <div id="cnCaption">
        <h2 tabindex="-1">接入明细 <small id="cnTotal" role="status"></small></h2>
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
  if(different)return '请核对升级计划，维护前先暂停接单并排空任务和补传。';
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
  const versionNote=missing?'—':different?'版本不同':row.unknown?'版本未知':'与控制端一致';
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
  const recent=path==='#connections/?state=rejected';
  const scope=recent?'':path.split('/')[1]||'';
  if(!recent&&path!=='#connections'&&path!=='#connections/'&&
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
  const recovery=get('#cnRecovery');
  const events=new AbortController();
  let state=recent?'rejected':'all',current=1,old=null;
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
    stale.hidden=false;
    stale.textContent='等待重新同步。请恢复网络连接后再核对接入状态。';
  }
  function filter(next='all'){
    if(recent&&next!=='rejected'&&location.hash===path)history.replaceState(null,'','#connections');
    state=next;
    current=1;
    sync();
  }
  function sync(){
    if(document.hidden||!$('#warning').hidden||pool===old)return offline();
    old=null;
    stale.hidden=true;
    live.hidden=false;
    controller.textContent='控制端 '+(pool.controllerVersion||'版本未知');
    const reports=Array.isArray(pool.workerConnections);
    const roster=Array.isArray(pool.registeredNodes);
    const attempts=new Map((pool.workerConnections||[]).map(r=>[r.id,r]));
    const known=new Map(pool.nodes.map(n=>[n.id,n]));
    const ids=roster?pool.registeredNodes:[...known.keys()];
    const q=search.value.trim().toLowerCase();
    const scopeIds=scope?ids.filter(id=>id===scope):ids;
    const rows=scopeIds.map(id=>connectionInfo(id,known.get(id),attempts.get(id))).filter(row=>{
      const n=row.node;
      return !q||[row.id,n?.name,n?.department,n?.group,row.version,row.attempt?.version].join(' ').toLowerCase().includes(q);
    });
    const warnings=[];
    if(!reports)warnings.push('控制端未提供拒绝记录，请核对版本。');
    if(!roster)warnings.push('控制端未提供登记清单，仅显示有历史记录的设备。');
    notice.hidden=!warnings.length;
    notice.textContent=warnings.join('');
    for(const key of Object.keys(connectionFilters)){
      const button=get('[data-state="'+key+'"]');
      button.disabled=(key==='rejected'&&!reports)||(key==='missing'&&!roster);
      if(button.disabled&&key===state)state='all';
    }
    for(const button of summary.children){
      const key=button.dataset.state;
      button.setAttribute('aria-pressed',String(key===state));
      button.querySelector('strong').textContent=button.disabled?'—':String(rows.filter(row=>row[key]).length);
    }
    if(state!=='rejected')recovery.value='';
    get('#cnRecoveryFilter').hidden=state!=='rejected';
    get('#cnRetention').hidden=state==='rejected'||!reports;
    const matches=rows.filter(row=>row[state]&&(!recovery.value||
      (recovery.value==='recovered')===(row.attempt.recoveredAt!==null)))
      .sort((a,b)=>a.rank-b.rank||a.id.localeCompare(b.id));
    const pages=Math.ceil(matches.length/20);
    current=Math.max(1,Math.min(current,pages));
    const message=!scopeIds.length?
      scope?'当前清单中找不到该设备，请核对节点 ID。':'暂无登记设备。请先在「节点管理」接入设备，完成登记后回到这里。':
      '没有匹配的设备。请重置筛选后再试。';
    const focused=table.contains(document.activeElement)&&document.activeElement.closest('.cnRow')?.dataset.id;
    update(table,!matches.length?empty(message):`<div class="panel cnTable">
      <div class="cnHead"><span>节点 ID / 归属</span><span>最近接受的心跳</span><span>上报版本与网关</span><span>接入记录与建议</span></div>
      ${matches.slice((current-1)*20,current*20).map(connectionRow).join('')}
    </div>`);
    if(focused&&document.activeElement===document.body)
      get('.cnRow[data-id="'+focused+'"] .cnDevice')?.focus({preventScroll:true});
    const count=get('#cnTotal'),text=matches.length+' 台 · '+connectionFilters[state];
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
  get('#cnReset').onclick=()=>{search.value='';filter();};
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
  sync();
}
