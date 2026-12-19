'use strict';

// A worker's late report is evidence for an operator, never the current job's
// result. Keep its text out of list data, the detail view and state refreshes.
const lateOutcome=outcome=>({succeeded:'成功',failed:'执行失败',uncertain:'结果不确定'})[outcome] || '未知';
const lateTime=ms=>Number.isFinite(ms)?date(ms):'未知';

function lateBadge(report){
  return `<span class="lateBadge">补传 · ${esc(lateOutcome(report.outcome))}</span>`;
}

function lateEvidence(run){
  const report=run.late;
  if(!report || !canOperate())return '';
  return `<div class="lateEvidence">
    <div class="lateLine">${lateBadge(report)}<span>Token ${Number.isFinite(report.tokens)?report.tokens.toLocaleString('zh-CN'):'未上报'}</span></div>
    <p>收到于 ${esc(lateTime(report.receivedAt))}</p>
    <p>补传不会覆盖当前结果或自动结案。请结合业务记录核对。</p>
    ${isAdmin()?`<div class="lateLine"><small>每次查看都会记录审计日志</small>
      <button type="button" data-late-output="${esc(run.attempt)}">查看补传原文</button></div>`:
      '<p>如需查看原文，请联系管理员。</p>'}
  </div>`;
}

let lateOutputDialog=null;
function resetLateOutput(){
  const dialog=lateOutputDialog;
  if(!dialog)return;
  lateOutputDialog=null;
  dialog.close();
  dialog.replaceChildren();
  dialog.remove();
}
window.addEventListener('pagehide',resetLateOutput);
document.addEventListener('visibilitychange',()=>{if(document.hidden)resetLateOutput();});

async function openLateOutput(id,attempt){
  if(!pool || !isAdmin() || !attemptsDialog?.open || !Number.isSafeInteger(attempt) || attempt<1 || lateOutputDialog)return;
  const parent=attemptsDialog,owner=pool.user.id;
  const dialog=document.createElement('dialog');
  dialog.id='lateOutputDialog';
  lateOutputDialog=dialog;
  dialog.setAttribute('aria-labelledby','lateOutputTitle');
  dialog.innerHTML=`<div class="dialogHead"><h2 id="lateOutputTitle">第 ${attempt} 次 · 补传原文</h2>
      <button type="button" class="simple" id="lateHide" aria-label="关闭补传原文">${icon('x')}</button></div>
    <div class="lateContent" tabindex="0">
      <p>任务 ID ${esc(id)}</p>
      <p id="lateReading" role="status">正在读取…</p>
      <p class="latePrivacy">仅供核查，请勿转发。关闭窗口或切到后台会清除本页原文。</p>
    </div>
    <div class="lateEnd"><button type="button" id="lateDone">关闭原文</button></div>`;
  document.body.append(dialog);
  const get=s=>dialog.querySelector(s);
  get('#lateHide').onclick=get('#lateDone').onclick=resetLateOutput;
  // Native dialog close events are queued. Clear the text synchronously on
  // Escape as well, so it cannot remain readable in a hidden dialog.
  dialog.oncancel=e=>{e.preventDefault();if(lateOutputDialog===dialog)resetLateOutput();};
  dialog.onclose=()=>{if(lateOutputDialog===dialog)resetLateOutput();};
  dialog.showModal();
  const current=()=>dialog.open && lateOutputDialog===dialog && parent===attemptsDialog && parent.open &&
    pool && pool.user.id===owner && isAdmin() && !document.hidden;
  try {
    const report=await request('jobs/'+encodeURIComponent(id)+'/attempts/'+attempt+'/late');
    if(!current())return;
    if(report.id!==id || report.attempt!==attempt || typeof report.output!=='string')
      throw Error('补传记录与任务不匹配');
    get('#lateReading').textContent=report.node+' / '+report.agent+' · '+lateOutcome(report.outcome)+' · '+lateTime(report.receivedAt);
    const text=document.createElement('pre');
    text.id='lateText';
    text.textContent=report.output || '（补传原文为空）';
    get('.lateContent').append(text);
  } catch(e){
    if(!current())return;
    get('#lateReading').textContent=(e.status?e.message:'无法读取补传原文，请检查连接与权限。')+' 请关闭后再试。';
    get('#lateReading').className='error';
  }
}

// Only metadata is loaded by this list. Opening a timeline never requests the text.
async function openLateList(trail=[]){
  if(!pool || !canOperate())return;
  const owner=pool.user.id,title='补传结果';
  info(title,'<p id="lateLoading" role="status">正在读取补传记录…</p>');
  const marker=$('#lateLoading');
  const active=()=>marker.isConnected && editor.open && pool && owner===pool.user.id && canOperate();
  const cursor=trail.at(-1);
  let data;
  try {
    data=await request('jobs/late'+(cursor?'?before='+encodeURIComponent(cursor):''));
  } catch(e){
    if(!active())return;
    info(title,`<p role="alert">${esc(e.status?e.message:'无法读取补传记录，请检查网络连接。')}</p>
      <button type="button" id="lateRetry">重试读取</button>`);
    $('#lateRetry').onclick=()=>openLateList(trail);
    return;
  }
  if(!active())return;
  const {items,now,nextBefore}=data;
  const rows=items.map(r=>`<li>
    <div class="lateLine"><strong><bdi>${esc(r.node)}</bdi> / <bdi>${esc(r.agent)}</bdi></strong>${lateBadge(r)}</div>
    <p>第 ${esc(r.attempt)} 次执行 · 收到于 ${esc(lateTime(r.receivedAt))}</p>
    <small>${esc(r.id)}</small>
    <div class="lateLine"><span>当前任务 ${pill(r.status)}</span>
      <button type="button" data-late-job="${esc(r.id)}" data-run-index="${esc(r.attempt)}">执行轨迹 ${icon('next')}</button></div>
  </li>`).join('');
  info(title,`<section id="lateList">
    <div class="lateLine"><p>按收到时间倒序 · ${esc(clock(now))} 读取</p>
      <button type="button" id="lateRefresh">${icon('refresh')}刷新</button></div>
    <p class="lateIntro">执行结果未能及时确认。下列补传记录仅供核查，任务状态和当前输出保持不变。</p>
    ${rows?`<ul>${rows}</ul>`:'<p class="runsEmpty">本页暂无补传记录。</p>'}
    ${trail.length || nextBefore?`<div class="lateLine latePager">
      <button type="button" id="latePrev" ${trail.length?'':'disabled'}>上一页</button>
      <span>第 ${trail.length+1} 页</span>
      <button type="button" id="lateNext" ${nextBefore?'':'disabled'}>下一页</button></div>`:''}
  </section>`);
  $('#lateRefresh').onclick=()=>openLateList();
  $('#latePrev')?.addEventListener('click',()=>openLateList(trail.slice(0,-1)));
  $('#lateNext')?.addEventListener('click',()=>openLateList([...trail,nextBefore]));
  $('#lateList').onclick=e=>{
    const button=e.target.closest('[data-late-job]');
    if(button && button.isConnected && pool && pool.user.id===owner && canOperate())
      openAttempts(button.dataset.lateJob,Number(button.dataset.runIndex));
  };
  $('#lateRefresh').focus({preventScroll:true});
}


function deliveryState(d){
  if(!d)return '回传未知';
  if(d.fault)return '回传故障';
  if(d.blocked)return '等待恢复接单';
  return d.pending?'待回传 '+d.pending+' 条':'无积压';
}

function pendingText(d){
  return d.fault && !d.pending ? '暂无法确认' : d.pending+' 条';
}

function deliveryView(n){
  if(!canOperate())return '';
  const d=n.delivery;
  const head=`<div class="tools"><h2>任务结果回传</h2>${action('lateList','','补传结果')}</div>`;
  if(!d)return `<section class="panel inset deliveryPanel">${head}
    <p>回传状态未知。执行机尚未上报，请核对版本及心跳。</p></section>`;
  const hint=d.fault?'执行机报告回传故障。请先检查该机日志和本地存储，保留待传记录。':
    d.blocked?'执行机在恢复回传期间暂停领取新任务。请检查网络与调度器连通性。':
    d.pending?'执行机仍有本地结果等待回传。请核对原任务状态，避免重复执行。':'';
  return `<section class="panel inset deliveryPanel">${head}
    ${!n.online?'<p class="notice">节点已离线，以下为上次上报的状态。</p>':''}
    ${infoRows({'回传状态':deliveryState(d),'本地待回传':pendingText(d),
      '最早待传时间':d.pending?lateTime(d.oldestAt):d.fault?'待核实':'无待传记录','累计过期清理':d.expired+' 条'})}
    ${hint?`<p class="notice">${esc(hint)}</p>`:''}
    ${d.expired?'<p>过期清理记录不代表调度器已收到结果，请结合业务记录核对。</p>':''}
  </section>`;
}

function deliveryQueue(){
  if(!pool || !canOperate())return;
  const score=d=>!d?-1:d.fault?4:d.blocked?3:d.pending?2:d.expired?1:0;
  const devices=pool.nodes.slice().sort((a,b)=>score(b.delivery)-score(a.delivery));
  const rows=devices.map(n=>{
    const d=n.delivery;
    const stats=d?['待回传 '+pendingText(d),'累计过期清理 '+d.expired+' 条',d.pending?'最早 '+lateTime(d.oldestAt):''].filter(Boolean).join(' · '):
      '执行机尚未上报';
    return `<li><div class="lateLine"><strong>${esc(n.name || n.id)}</strong><span>${esc(deliveryState(d))}</span></div>
      <p>${esc(stats)}</p>
      <div class="lateLine"><small>${esc(n.id)} · ${esc(n.online?'在线':'离线')}</small>
        <a href="#nodes/${encodeURIComponent(n.id)}">设备详情 ${icon('next')}</a></div></li>`;
  }).join('');
  info('执行机回传状态',`<section id="deliveryList"><p class="lateIntro">按执行机上次心跳显示，离线设备可能有变化。故障和积压优先。</p>
    <ul>${rows}</ul></section>`);
  for(const link of document.querySelectorAll('#deliveryList a'))link.onclick=()=>editor.close();
}
