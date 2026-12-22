'use strict';

// Employee views use only the personal projection. Never infer a routing
// failure from the operator diagnostics or expose a Worker's identity.
let progressSession=null;
let personalRead=0, personalPending=null, personalRetry=null;
function resetProgress(){
  personalRead++;
  personalPending=personalRetry=null;
  progressSession?.dispose();
  progressSession=null;
}
function progressEntry(){
  if(role()!=='employee')return '';
  return `<div class="epShortcuts"><a href="#progress" id="epProgress">
    <strong>${icon('events')}任务进度</strong>
    <span>${['queued','running','review'].map(key=>`<span>${states[key]} <b data-state="${key}">${pool.counts?.[key]??0}</b></span>`).join('')}</span>
    ${icon('next')}
  </a>${sentLink()}${resultLink()}</div>`;
}

const pgButton=(id,label,style='')=>`<button type="button" id="pg${id}" class="${style}">${label}</button>`;
const pgSource=p=>p.source==='schedule'?'定时派单':'手动派单';
const pgBadge=j=>j.progress.code==='resolved'?'<span class="pill cancelled"><span class="dot"></span>已核查结案</span>':pill(j.status);
function pgElapsed(j){
  const running=j.status==='running';
  const start=running?j.progress.startedAt:j.updatedAt;
  if(!['running','queued'].includes(j.status)||!Number.isFinite(start))return '';
  const minutes=Math.max(0,Math.floor((j.progress.now-start)/60000));
  return (running?'已执行 ':'本轮等待 ')+(minutes<1?'不足 1 分钟':minutes<60?minutes+' 分钟':
    Math.floor(minutes/60)+' 小时 '+(minutes%60)+' 分钟');
}
function pgLayout(){
  const filters={'':'全部状态',attention:'需关注',...states,cancelled:'已取消（含已结案）'};
  delete filters.pending;
  return `<div class="pgBar">
      <a class="back" href="#jobs">${icon('next')}我的任务</a>
      <div><small id="pgStamp"></small>${pgButton('Refresh',icon('refresh')+'刷新进度')}</div>
    </div>
    <form id="pgForm" class="panel" autocomplete="off">
      <label class="pgSearchBox">${icon('searchIcon')}<input type="search" id="pgQ" aria-label="任务 ID、智能体或岗位" placeholder="搜索任务 ID、智能体或岗位" maxlength="120"></label>
      <select id="pgStatus" aria-label="任务状态">${options(filters)}</select>
      <select id="pgSource" aria-label="派单来源">${options({'':'全部来源',manual:'手动派单',schedule:'定时派单'})}</select>
      <select id="pgTarget" aria-label="派单目标">${options({'':'全部目标',agent:'智能体',role:'岗位'})}</select>
      <div><button type="submit" class="primary" id="pgSearch">查询</button>${pgButton('Reset','重置','simple')}</div>
    </form>
    <div id="pgResults" aria-live="polite"></div>`;
}

function pgRow(j){
  const p=j.progress,elapsed=pgElapsed(j);
  return `<article class="pgRow" data-id="${esc(j.id)}" data-status="${esc(j.status)}" data-code="${esc(p.code)}">
    <div class="pgTarget"><div><span>${employeeLabel(j.byRole)}</span><strong>${esc(j.agent)}</strong></div><small>${esc(j.id)}</small></div>
    <div class="pgMeta"><span>${pgSource(p)}</span><small>${date(j.updatedAt)}</small></div>
    <div class="pgState">${pgBadge(j)}${elapsed?`<small>${elapsed}</small>`:''}</div>
    <div class="pgAdvice">${p.attention?'<b>需关注</b>':''}<strong>${esc(p.reason)}</strong><small>${esc(p.action)}</small></div>
    ${button('job',j.id,'任务详情'+icon('next'),'simple')}
  </article>`;
}

function pgList(data,filter){
  const {counts,total,page,pageSize,items}=data,pages=Math.max(1,Math.ceil(total/pageSize));
  const buckets={all:'全部任务',attention:'需关注',queued:states.queued,running:states.running};
  return `<div id="pgSummary" role="group" aria-label="按状态筛选">
    ${Object.entries(buckets).map(([key,label])=>`<button type="button" data-state="${key}" aria-pressed="${key===(filter||'all')}">
      <span>${label}</span><strong>${counts[key]}</strong></button>`).join('')}
    </div>
    <div class="pgBar pgCaption"><h2>进度明细 <small>${total} 条 · 最近更新优先</small></h2>
      <small>上方计数涵盖全部状态。任务异常、结果需核对或排队超过 5 分钟时，查看「需关注」。</small></div>
    ${items.length?`<div class="panel">
      <div class="pgHead"><span>派单目标 / 任务 ID</span><span>来源 / 更新时间</span><span>进度</span><span>当前情况与建议</span><span>操作</span></div>
      ${items.map(pgRow).join('')}
    </div>`:empty(counts.all||filter||$('#pgQ').value||$('#pgTarget').value||$('#pgSource').value?
      '没有符合条件的任务。可重置筛选，查看其他任务。':'还没有任务。前往 <a href="#jobs">我的任务</a> 创建第一条任务。')}
    ${pages>1?`<div class="pgBar pgPages"><small>第 ${page} / ${pages} 页 · 每页 ${pageSize} 条</small>
      <div><button type="button" id="pgFirst" ${page===1?'disabled':''}>首页</button>
      <button type="button" id="pgPrev" ${page===1?'disabled':''}>上一页</button>
      <button type="button" id="pgNext" ${page>=pages?'disabled':''}>下一页</button></div></div>`:''}`;
}

function renderProgress(){
  if(role()!=='employee')return resetProgress();
  if(progressSession)return progressSession.sync();
  const host=$('#content'),root=document.createElement('section');
  views.delete(host);
  root.id='pgPage';
  root.innerHTML=pgLayout();
  host.replaceChildren(root);
  const owner=pool.user.id,field=key=>root.querySelector('#pg'+key);
  const form=field('Form'),results=field('Results'),stamp=field('Stamp');
  let current=1,dirty=false,version=0,timestamp=null,baseline,needsResume=false;
  const session=progressSession={dispose:()=>root.remove(),sync,refresh,offline,hide};
  const live=()=>progressSession===session&&page==='progress'&&pool?.user?.id===owner&&role()==='employee'&&root.isConnected;

  // State polling can flag a stale snapshot. Read all personal history only
  // on entry, on explicit refresh/filtering, and once after returning.
  function sync(){
    if(timestamp===null)return;
    const old=pool.now-timestamp>=60000||baseline!==JSON.stringify(pool.counts);
    stamp.textContent='截至 '+clock(timestamp)+(old?' · 建议刷新':'');
    stamp.classList.toggle('pgStale',old);
  }
  function refresh(explicit){
    if(!live()||document.hidden||(!explicit&&!needsResume))return;
    needsResume=false;
    if(!dirty)return load(current);
  }
  function hide(){
    needsResume=true;
    version++;
    if(!dirty)notice('返回后重新读取进度。');
  }
  function offline(){
    if(!live()||dirty)return;
    version++;
    notice('连接已中断，请恢复网络后刷新进度。',true);
  }
  function notice(text,failed=false){
    timestamp=null;
    stamp.textContent='';
    results.innerHTML=failed?`<div class="panel pgNotice" id="pgListError" role="alert"><span>${text}</span>
      ${pgButton('Retry','重新查询')}</div>`:empty(text);
  }
  function edit(){
    version++;
    dirty=true;
    field('Refresh').disabled=true;
    notice('筛选条件已修改，请点击查询。');
  }
  async function load(number,scroll=false){
    if(!live()||document.hidden)return;
    const ticket=++version,q=field('Q').value.trim(),filter=field('Status').value;
    if(invalidHistoryInput(q)||/cp_[a-z0-9_-]{43}/i.test(q))
      return notice('请仅填写任务 ID、智能体或岗位，勿输入令牌。',true);
    current=number;
    dirty=false;
    needsResume=false;
    field('Refresh').disabled=false;
    baseline=JSON.stringify(pool.counts);
    notice('正在查询个人任务进度…');
    try{
      const data=await request('jobs/progress',{page:number,filter,source:field('Source').value,target:field('Target').value,q});
      if(!live()||ticket!==version||document.hidden)return;
      const last=Math.max(1,Math.ceil(data.total/data.pageSize));
      if(number>last)return load(last,scroll);
      results.innerHTML=pgList(data,filter);
      timestamp=data.now;
      sync();
      if(scroll)results.scrollIntoView({block:'start'});
    }catch{
      if(live()&&ticket===version)notice('无法读取任务进度，请检查连接和登录状态。',true);
    }
  }
  // A text field can emit change on blur after a successful search.
  form.oninput=edit;
  form.onchange=e=>{if(e.target!==field('Q'))edit();};
  form.onsubmit=e=>{e.preventDefault();void load(1);};
  root.addEventListener('click',e=>{
    const b=e.target.closest('button');
    if(!b||!live())return;
    const status=b.dataset.state;
    if(status){
      const fieldStatus=field('Status');
      fieldStatus.value=status==='all'||status===fieldStatus.value?'':status;
      return void load(1);
    }
    switch(b.id){
      case 'pgReset':form.reset();return void load(1);
      case 'pgRefresh':case 'pgRetry':return void load(current);
      case 'pgFirst':return void load(1,true);
      case 'pgNext':return void load(current+1,true);
      case 'pgPrev':return void load(current-1,true);
    }
  });
  if(document.hidden)hide();
  else void load(1);
}

function pgAttempts(j){
  if(!j.attempts)return '';
  const {runs,totalRuns}=j.progress;
  const outcomes={running:'执行中',succeeded:'已完成',failed:'失败',uncertain:'结果待核实'};
  return `<details id="pgAttempts"><summary>尝试记录 · 共 ${j.attempts} 次</summary>
    ${totalRuns>runs.length?`<small>仅显示最近 ${runs.length} 条时间记录。</small>`:''}
    ${j.attempts>totalRuns?`<small>${j.attempts-totalRuns} 次尝试未记录时间。</small>`:''}
    ${runs.map(run=>`<div class="pgAttempt" data-attempt="${run.attempt}">
      <strong>第 ${run.attempt} 次</strong>
      <span>${outcomes[run.outcome]||'未确认'}${run.requeued?' · 已自动重排':''}</span>
      <small>开始 ${run.startedAt==null?'未记录':date(run.startedAt)}
        ${run.endedAt!=null?' · 结束 '+date(run.endedAt):''}</small>
    </div>`).join('')}
  </details>`;
}

function pgDetail(j){
  const p=j.progress;
  const schedule=j.scheduleId?button('schedule',j.scheduleId,icon('clock')+'查看计划'):'';
  return `<section id="pgDetail" data-id="${esc(j.id)}" data-status="${esc(j.status)}" data-code="${esc(p.code)}">
    <div class="pgHero" data-attention="${p.attention}">
      <div class="pgBar"><strong>${j.byRole?'按岗位分配':'指定智能体'} · ${esc(j.agent)}</strong>${pgBadge(j)}</div>
      <h3>${esc(p.reason)}</h3>
      <p>${p.code==='succeeded'&&!p.attention?'执行结果见下方。':esc(p.action)}</p>
      <strong id="pgElapsed" hidden></strong>
      ${p.waitingUntil==null?'':`<small>排队截止 ${date(p.waitingUntil)}，超时未领取将自动取消。</small>`}
      ${p.resolvedAt==null?'':`<small>结案时间 ${date(p.resolvedAt)}</small>`}
    </div>
    <div class="pgBar pgActions">
      ${pgButton('RefreshDetail',icon('refresh')+'刷新进度')}
      <div>${followToggle(j)}${schedule}${jobAction(j)}</div>
    </div>
    ${reuseDetail(j)}
    ${handoffDetail(j)}
    <div class="pgIdentity"><div><small>任务 ID</small>${pgButton('Copy',icon('copy')+'复制任务 ID','simple')}</div>
      <span id="pgTaskId">${esc(j.id)}</span><small role="status" id="pgFeedback"></small></div>
    <div class="pgTimes">
      <div><small>${pgSource(p)} · 提交时间</small>${date(j.createdAt)}</div>
      <div><small>最近更新</small>${date(j.updatedAt)}</div>
      ${j.scheduleDueAt==null?'':`<div><small>计划时间（本地）</small>${date(j.scheduleDueAt)}</div>`}
    </div>
    ${pgAttempts(j)}
    ${j.status==='succeeded'?resultText(j,'data-scroll-key="pg-output"'):''}
    <h3>任务指令</h3><pre data-scroll-key="pg-prompt">${esc(j.prompt)}</pre>
    <small>单次超时 ${j.timeoutSec} 秒 · 自动尝试上限 ${j.maxAttempts} 次 · 结果不明时${j.safeToReplay?'在剩余次数内重派':'待核查'}</small>
  </section>`;
}

function personalDetailError(text){
  const body=$('#detailBody');
  views.delete(body);
  body.innerHTML=`<div id="pgDetailError" class="pgNotice" role="alert"><span>${esc(text)}</span>${pgButton('DetailRetry','重新查询')}</div>`;
}

function stalePersonalDetail(hidden=false){
  if(pool?.user?.role!=='employee'||!selected)return;
  personalRead++;
  personalPending=null;
  personalRetry=hidden?null:selected;
  if($('#detail').open)personalDetailError(hidden?'返回后重新核对任务状态。':'连接已中断，请恢复网络后重新查询。');
  else selected=null;
}

async function showPersonalDetail(target,explicit=false){
  if(document.hidden||(!explicit&&(personalPending===target||personalRetry===target)))return;
  // A heartbeat can arrive just after opening a fresh detail. Avoid a
  // redundant read while the dialog is settling or a user is tapping it.
  if(!explicit&&$('#pgDetail')?.dataset.id===target.id&&performance.now()-target.progressReadAt<2000)return;
  const owner=pool.user.id,ticket=++personalRead,dialog=$('#detail'),body=$('#detailBody');
  const startedOpen=dialog.open;
  const valid=()=>ticket===personalRead&&selected===target&&!document.hidden&&(!startedOpen||dialog.open)&&
    pool?.user?.id===owner&&role()==='employee';
  personalRetry=null;
  personalPending=target;
  try{
    const j=await request('jobs/'+encodeURIComponent(target.id));
    if(!valid())return;
    if(!j?.progress||j.id!==target.id)throw Error();
    const same=$('#pgDetail')?.dataset.id===j.id;
    const expanded=same&&$('#pgAttempts')?.open;
    const focus=same&&body.contains(document.activeElement)?document.activeElement.id:'';
    if(!same)body.replaceChildren();
    update(body,pgDetail(j));
    if(expanded&&$('#pgAttempts'))$('#pgAttempts').open=true;
    if(focus&&document.activeElement===document.body)document.getElementById(focus)?.focus({preventScroll:true});
    const elapsed=pgElapsed(j);
    $('#pgElapsed').textContent=elapsed;
    $('#pgElapsed').hidden=!elapsed;
    target.progressReadAt=performance.now();
  }catch(error){
    if(!valid())return;
    personalRetry=target;
    personalDetailError([403,404].includes(error.status)?'未找到可查看的个人任务。':'无法确认任务状态，请检查网络后重试。');
  }finally{
    if(ticket===personalRead)personalPending=null;
  }
  $('#detailTitle').textContent='任务详情';
  if(!dialog.open)dialog.showModal();
}

async function copyPersonalId(target){
  const feedback=$('#pgFeedback'),label=$('#pgTaskId');
  const valid=()=>feedback?.isConnected&&target===selected&&$('#detail').open&&!document.hidden;
  if(!valid()||label?.textContent!==target.id)return;
  try{
    await navigator.clipboard.writeText(target.id);
    if(valid())feedback.textContent='已复制任务 ID';
  }catch{
    if(!valid())return;
    const range=document.createRange(),selection=window.getSelection();
    range.selectNodeContents(label);
    selection.removeAllRanges();
    selection.addRange(range);
    feedback.textContent='请手动复制上方任务 ID。';
  }
}

document.getElementById('detailBody').addEventListener('click',e=>{
  if(pool?.user?.role!=='employee'||!selected)return;
  const id=e.target.closest('button')?.id;
  if(id==='pgCopy')void copyPersonalId(selected);
  if(id==='pgRefreshDetail'||id==='pgDetailRetry')void showPersonalDetail(selected,true);
});

function hidePersonalProgress(){
  progressSession?.hide();
  stalePersonalDetail(true);
}
document.addEventListener('visibilitychange',()=>{if(document.hidden)hidePersonalProgress();});
window.addEventListener('pagehide',hidePersonalProgress);
