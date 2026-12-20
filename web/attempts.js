'use strict';

let attemptsDialog=null;
function resetAttempts(){
  resetLateOutput();
  const dialog=attemptsDialog;
  if(!dialog) return;
  attemptsDialog=null;
  dialog.close();
  dialog.remove();
}

// Use the controller's clock for open attempts. An unknown timestamp never
// means epoch zero, and a lost worker is not confirmation that the job stopped.
function attemptDuration(run,now){
  const end=run.outcome==='running'?now:run.endedAt;
  if(!Number.isFinite(run.startedAt) || !Number.isFinite(end) || end<run.startedAt) return '未知';
  const ms=end-run.startedAt, seconds=Math.floor(ms/1000);
  if(ms<1000) return ms+' 毫秒';
  if(seconds<60) return (Math.floor(ms/100)/10)+' 秒';
  return (seconds>=3600?Math.floor(seconds/3600)+' 小时 ':'')+Math.floor(seconds/60)%60+' 分 '+seconds%60+' 秒';
}

function attemptRow(run,now){
  const {attempt,outcome,node,agent,requeued,startedAt,endedAt,tokens}=run;
  const labels={succeeded:'成功',failed:'执行失败',uncertain:'结果不确定',running:'执行中'};
  const lost=outcome==='uncertain',running=outcome==='running';
  const fmt=t=>Number.isFinite(t)?esc(date(t)):'未采集';
  const duration=attemptDuration(run,now);
  return `<li class="runEntry ${esc(outcome)}" data-run="${esc(attempt)}">
    <div class="runIdentity">
      <h3>第 ${esc(attempt)} 次</h3>
      <span class="runLabel">${esc(labels[outcome]||'未采集')}</span>
      ${requeued?'<span class="runAgain">已自动重排</span>':''}
    </div>
    <div class="runMachine">${icon('server')}<bdi>${esc(node || '节点未采集')}</bdi>
      <span aria-hidden="true">/</span><bdi>${esc(agent || '智能体未采集')}</bdi></div>
    <div class="runTimes">
      <span>开始 <time>${fmt(startedAt)}</time></span>
      ${running?'':`<span>${lost?'判定':'结束'} <time>${fmt(endedAt)}</time></span>`}
    </div>
    <div class="runMetrics">
      <span>${running?'已运行':lost?'至判定':'用时'} <strong>${esc(duration)}</strong></span>
      ${run.late?'':`<span>Token <strong>${Number.isFinite(tokens)?tokens.toLocaleString('zh-CN'):'未上报'}</strong></span>`}
    </div>
    ${lost?'<p class="runWarning">可能失联或超时，也可能是执行机未能确认结果。请先核查，避免重复执行。</p>':''}
    ${run.late?lateEvidence(run):''}
  </li>`;
}

function openAttempts(id,anchor=null,ledger=null){
  if(!id || !pool || !canOperate()) return;
  resetAttempts();
  const dialog=document.createElement('dialog');
  attemptsDialog=dialog;
  const fromDetail=$('#detail').open && selected?.id===id ? selected : null;
  dialog.id='attemptsDialog';
  dialog.setAttribute('aria-labelledby','attemptsTitle');
  dialog.innerHTML=`
    <div class="dialogHead">
      <div class="runsTitle"><span>${icon('flow')}</span><div>
        <h2 id="attemptsTitle">执行轨迹</h2><p>最近领取的记录排在前面</p>
      </div></div>
      <button type="button" id="runsClose" class="simple" aria-label="关闭执行轨迹">${icon('x')}</button>
    </div>
    <div class="runsBody" role="region" aria-label="执行记录" tabindex="0">
      <div class="runsSummary">
        <div class="runsLine"><div id="runsStatus" role="status"></div>
          <button type="button" id="runsRefresh">${icon('refresh')}刷新</button></div>
        <p>任务 ID <bdi>${esc(id)}</bdi></p>
        <p id="runsMissing" hidden></p>
      </div>
      <div id="runsProblem" hidden><p role="alert"></p>
        <button type="button" id="runsRetry">重试读取</button></div>
      <div id="runsList"></div>
    </div>
    <div class="runsFoot">
      <button type="button" id="runsDetail" class="simple">${fromDetail?'返回详情':'任务详情'}</button>
      <div id="runsPages" hidden>
        <button type="button" id="runsPrev">上一页</button>
        <span id="runsPage" aria-live="polite"></span>
        <button type="button" id="runsNext">下一页</button>
      </div>
      <span id="runsTime"></span>
    </div>`;
  document.body.append(dialog);
  dialog.onclose=()=>{if(attemptsDialog===dialog)resetAttempts();};
  const get=s=>dialog.querySelector(s);
  const body=get('.runsBody'),list=get('#runsList'),status=get('#runsStatus'),missing=get('#runsMissing');
  const problem=get('#runsProblem'),prev=get('#runsPrev'),next=get('#runsNext');
  const owner=pool.user?.id;
  const active=()=>dialog.open && attemptsDialog===dialog && pool && pool.user?.id===owner && canOperate() &&
    (!fromDetail || $('#detail').open && selected===fromDetail) &&
    (!ledger || ledgerSession===ledger && ledger.dialog.open);
  list.onclick=e=>{
    const button=e.target.closest('[data-late-output]');
    if(button && active() && isAdmin() && list.getAttribute('aria-busy')!=='true')
      openLateOutput(id,Number(button.dataset.lateOutput));
  };
  get('#runsClose').onclick=resetAttempts;
  get('#runsDetail').onclick=()=>{
    if(!active())return;
    resetAttempts();
    if(fromDetail){
      $('#detail [data-action=attempts]')?.focus({preventScroll:true});
      return;
    }
    if(ledger)return openScopedDetail(id,{fromLedger:ledger});
    selected={type:'job',id};
    showDetail();
  };
  // The cursor trail only advances after a successful read. Refresh starts at
  // the newest run so a newly queued retry is visible even from an older page.
  let trail=[],cursor=null,revision=0;
  async function load(proposed,moveFocus=false,locate=false){
    if(!active())return;
    resetLateOutput();
    const ticket=++revision;
    const before=proposed.at(-1);
    const current=()=>active() && ticket===revision;
    prev.disabled=next.disabled=true;
    body.scrollTop=0;
    problem.hidden=true;
    status.textContent='正在读取执行记录…';
    list.setAttribute('aria-busy','true');
    if(moveFocus)body.focus({preventScroll:true});
    try {
      const data=await request('jobs/'+encodeURIComponent(id)+'/attempts'+(before?'?before='+encodeURIComponent(before):''));
      if(!current())return;
      if(data.id!==id || !Array.isArray(data.runs))throw Error('执行记录与任务不匹配，请刷新后核对。');
      const {runs,attempts,now}=data;
      // Find a specific attempt without walking a long history. The cursor
      // is exclusive. Older pages can come back to this run and then to latest.
      if(locate && !before && data.nextBefore && anchor<data.nextBefore)
        return load([anchor+1],false,true);
      trail=proposed;
      cursor=data.nextBefore;
      status.innerHTML=pill(data.status)+`<strong>共执行 ${esc(attempts)} 次</strong>`;
      missing.hidden=!data.missing;
      missing.textContent=missing.hidden?'':`有 ${data.missing} 次执行缺少轨迹，可能发生在启用记录之前。`;
      list.innerHTML=runs.length?`<ol class="runTimeline">${runs.map(run=>attemptRow(run,now)).join('')}</ol>`:
        `<p class="runsEmpty">${attempts?'本页没有可显示的执行记录。':'尚无执行记录，智能体领取任务后会在此显示。'}</p>`;
      get('#runsPages').hidden=!trail.length && !cursor;
      const targeted=!!anchor && trail[0]===anchor+1;
      prev.textContent=targeted && trail.length===1?'最新记录':'上一页';
      get('#runsPage').textContent=targeted?'指定记录':'第 '+(trail.length+1)+' 页';
      if(locate){
        const found=get('[data-run="'+anchor+'"]');
        if(found){
          found.classList.add('lateTarget');
          if(found.getBoundingClientRect().bottom>body.getBoundingClientRect().bottom)
            found.scrollIntoView({block:'start'});
        } else {
          problem.hidden=false;
          get('#runsProblem p').textContent='未找到对应执行记录，请刷新后核对。';
          get('#runsRetry').onclick=()=>load([],true,true);
        }
      }
      get('#runsTime').textContent=clock(now)+' 更新';
      get('#runsTime').hidden=!get('#runsPages').hidden;
      get('#runsRefresh').title=trail.length?'刷新并回到最新执行记录':'刷新执行记录';
    } catch(e){
      if(!current())return;
      status.textContent='执行记录读取失败';
      problem.hidden=false;
      get('#runsProblem p').textContent=(e.status?e.message:'请检查网络和调度器连接。')+
        (list.childElementCount?' 下方保留上次成功读取的记录。':'');
      get('#runsRetry').onclick=()=>load(proposed,true,locate);
    } finally {
      if(current()){
        list.setAttribute('aria-busy','false');
        prev.disabled=!trail.length;
        next.disabled=!cursor;
      }
    }
  }
  prev.onclick=()=>load(trail.slice(0,-1),true);
  next.onclick=()=>load([...trail,cursor],true);
  get('#runsRefresh').onclick=()=>load([]);
  dialog.showModal();
  load([],false,Number.isSafeInteger(anchor) && anchor>0);
}
