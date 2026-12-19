'use strict';

// Keep this work list separate from the latest 200 jobs. A device warning
// can concern an older pinned task or an earlier run of a completed job.
const impactReasons={
  outbox:['回传异常','检查本机结果队列、目录权限与控制端版本。先保留原数据，再恢复接单。'],
  draining:['补传中','等待 Worker 补传原结果。过期租约的报告仅供核查。'],
  offline:['设备离线','检查电源、网络和 Worker。断线时任务仍可能在执行。'],
  inventory:['清单缺失','核对 Worker 版本，等待设备上报 OpenClaw 清单。'],
  stale:['探测过期','检查两端时钟和设备探测，确认 Gateway 状态。'],
  gateway:['网关未就绪','在设备详情核查 OpenClaw Gateway，确认可用后刷新。'],
  agents:['无可用智能体','核对本机授权、资源池限制和智能体暂停设置。'],
  probe:['探测异常','查看设备上报的状态，确认 OpenClaw 能正常响应。'],
  maintenance:['维护中','先核对运维记录和在途任务，确认设备状态。'],
  paused:['已暂停接单','核对暂停原因，确认任务已交接后再决定是否恢复接单。']
};
const impactGroups={
  review:['待核查','请先到业务系统核对实际结果，再决定结案或重试。'],
  running:['执行中','显示在本机领取、控制端仍在等待结果的任务。设备掉线后，执行状态可能有变化。'],
  queued:['指定排队','只列出固定到本机的排队任务。按角色派单时，实际智能体在领取时确定。'],
  replayed:['结果不明后重派','原结果不明、已自动重排的执行次数。即使后续成功，也要核对是否重复执行。'],
  failed:['已失败','当前仍为失败、最后一次结果来自本机的任务。'],
  succeeded:['已完成','当前已成功、最后一次结果来自本机的任务。']
};
const impactLabel=d=>d.reasons.map(k=>impactReasons[k][0]).join(' · ') || '设备已就绪';
const impactTitle=d=>`<strong>${esc(d.name||d.id)}</strong>${d.name||d.resourceGroup?`<small>${esc([d.name&&d.id,d.resourceGroup].filter(Boolean).join(' · '))}</small>`:''}`;
const impactTool=(id,text)=>`<button type="button" id="${id}">${text}</button>`;
function impactBar(data,back){
  return `<div class="impactBar">
    ${back?impactTool('impactBack','返回清单'):''}
    <span>${esc(clock(data.now))} 读取</span>
    ${impactTool('impactRefresh',icon('refresh')+'刷新')}</div>`;
}
function impactListView(data){
  return `<section class="impact" id="impactList">${impactBar(data,false)}
    ${data.items.length?`<p>按待核查和近 24 小时结果不明后重派的次数优先排列。暂停或维护中的设备可能仍有任务在执行。</p>
      <ul>${data.items.map(d=>{
        const c=d.counts;
        const stats=[c.review&&c.review+' 待核查',c.replayed&&c.replayed+' 次结果不明后重派',c.running&&c.running+' 执行中',c.queued&&c.queued+' 指定排队'].filter(Boolean);
        return `<li><button type="button" data-device="${esc(d.id)}">
          <span>${impactTitle(d)}<span class="impactStats">${stats.join(' · ')}</span></span>
          <span class="impactFlag ${d.reasons.length?'hold':''}">${esc(impactLabel(d))}</span>${icon('next')}
        </button></li>`;
      }).join('')}</ul>`:'<p role="status">当前没有需要跟进的设备任务。仍可从设备详情查看执行情况。</p>'}
  </section>`;
}

function impactJob(j,group){
  const replay=group==='replayed',queued=group==='queued';
  const label=replay?'第 '+j.attempt+' 次 · '+j.agent:queued&&j.byRole?'角色 '+j.agent:j.assignedAgent||j.agent;
  const when=queued?'入队':replay?'重排':group==='running'?'领取':group==='review'?'转入核查':'回传';
  return `<li><div class="impactJobLine"><strong>${esc(label)}</strong>${replay?`<span>当前 ${pill(j.status)}</span>`:pill(j.status)}</div>
    <small>${when}于 ${esc(date(j.at))}${j.byRole&&!queued?' · 角色 '+esc(j.agent):''}</small>
    <code>${esc(j.id)}</code>
    <div class="impactJobTools">
      <button type="button" class="simple" data-inspect="${esc(j.id)}">任务详情</button>
      ${replay||j.attempts?`<button type="button" data-track="${esc(j.id)}">执行轨迹</button>`:''}
      ${queued?`<button type="button" data-check="${esc(j.id)}">派单诊断</button>`:''}
    </div></li>`;
}
function impactDeviceView(d,back,pageNo){
  const subset=keys=>keys.map(k=>`<button type="button" data-group="${k}" aria-pressed="${d.group===k}">
    <span>${impactGroups[k][0]}</span><b>${d.counts[k]}</b></button>`).join('');
  const hold=d.reasons.length>0;
  return `<section class="impact" id="impactDevice">${impactBar(d,back)}
    <div class="impactHead ${hold?'hold':''}">
      <div class="impactJobLine"><div>${impactTitle(d)}</div><a href="#nodes/${encodeURIComponent(d.id)}">设备详情 ${icon('next')}</a></div>
      <p><b>${esc(impactLabel(d))}</b> · ${d.lastSeen?'心跳距今 '+esc(elapsedLabel(d.now,d.lastSeen)):'暂无近期心跳'}</p>
      <p>${hold?esc(impactReasons[d.reasons[0]][1]):'按当前上报可参与调度。具体任务还取决于技能、权限与并发。'}</p>
    </div>
    <div class="impactGroups" role="group" aria-label="当前任务">${subset(['review','running','queued'])}</div>
    <div class="impactCaption">近 24 小时</div>
    <div class="impactGroups" role="group" aria-label="近 24 小时">${subset(['replayed','failed','succeeded'])}</div>
    <p class="impactBrief" role="status">${esc(impactGroups[d.group][1])}</p>
    <ul id="impactJobs">${d.jobs.map(j=>impactJob(j,d.group)).join('')}</ul>
    ${d.jobs.length?'':`<p class="impactEmpty">本页没有符合条件的记录。${pageNo>1?'请返回上一页或刷新列表。':''}</p>`}
    ${pageNo>1||d.nextAfter?`<div class="impactPager">
      ${pageNo>1?impactTool('impactPrev','上一页'):''}
      <span>第 ${pageNo} 页</span>${d.nextAfter?impactTool('impactNext','下一页'):''}
    </div>`:''}
  </section>`;
}

async function openImpact(id='',group='',trail=[],back=false){
  if(!pool||!canOperate())return;
  const owner=pool.user.id;
  const title=id?'设备任务追踪':'需要跟进的设备';
  info(title,'<p id="impactLoading" role="status">正在读取任务状态…</p>');
  const marker=$('#impactLoading');
  const active=()=>marker.isConnected&&editor.open&&pool&&owner===pool.user.id&&canOperate();
  const query=new URLSearchParams();
  if(group)query.set('group',group);
  if(trail.length)query.set('after',trail.at(-1));
  let data;
  try{
    data=await request('nodes/'+(id?encodeURIComponent(id)+'/':'')+'impact'+(query.size?'?'+query:''));
  }catch(error){
    if(!active())return;
    info(title,`<p role="alert">${esc(error.status?error.message:'未能读取设备任务。请检查网络后重试。')}</p>
      <div class="queuePager">${back?impactTool('impactBack','返回清单'):''}${impactTool('impactRetry','重试读取')}</div>`);
    $('#impactBack')?.addEventListener('click',()=>openImpact());
    $('#impactRetry').onclick=()=>openImpact(id,group,trail,back);
    return;
  }
  if(!active())return;
  info(title,id?impactDeviceView(data,back,trail.length+1):impactListView(data));
  const area=id?$('#impactDevice'):$('#impactList');
  const show=(k,t=[])=>openImpact(id,k,t,back);
  $('#impactRefresh').onclick=()=>show(data.group||'');
  $('#impactBack')?.addEventListener('click',()=>openImpact());
  $('#impactNext')?.addEventListener('click',()=>show(data.group,[...trail,data.nextAfter]));
  $('#impactPrev')?.addEventListener('click',()=>show(data.group,trail.slice(0,-1)));
  area.addEventListener('click',event=>{
    const el=event.target.closest('button,a');
    if(!el||!area.isConnected||!pool||owner!==pool.user.id||!canOperate())return;
    const {device,group:choice,inspect,track,check}=el.dataset;
    if(device)return openImpact(device,'',[],true);
    if(choice)return show(choice);
    if(el.tagName==='A'){editor.close();return;}
    if(track)return openAttempts(track);
    if(check)return openDiagnostic(check);
    if(inspect){
      selected={type:'job',id:inspect};
      showDetail();
    }
  });
  const focus=area.querySelector('[aria-pressed=true]') || $('#impactRefresh');
  focus.focus({preventScroll:true});
}
