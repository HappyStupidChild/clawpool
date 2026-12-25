'use strict';

function elapsedLabel(now,at) {
  const mins=Math.max(0,Math.floor((now-at)/60000));
  if(mins<1)return '不足 1 分钟';
  if(mins<60)return mins+' 分钟';
  if(mins<1440)return Math.floor(mins/60)+' 小时 '+mins%60+' 分钟';
  return Math.floor(mins/1440)+' 天 '+Math.floor(mins%1440/60)+' 小时';
}

// Counts are computed over the full queue. Each row points to the source of truth.
function dutyPanel(missing=0){
  if(!canOperate()||!pool.attention)return '';
  const {queue,operations,backup}=pool.attention;
  const entries=[];
  const add=(label,note,control,urgent=false)=>entries.push(`<li class="${urgent?'urgent':''}">
    <span class="dutyMark" aria-hidden="true">${icon(urgent?'events':'clock')}</span>
    <div><strong>${esc(label)}</strong><p>${esc(note)}</p></div>${control}</li>`);
  const link=(target,label)=>`<a href="#${target}">${label} ${icon('next')}</a>`;
  if(pool.following?.unread)add(pool.following.unread+' 项关注任务有新动态','核对最新状态，查看完成结果或跟进异常',link('following','我的关注'));
  if(pool.counts.review)add(pool.counts.review+' 项任务结果待核查','先核对实际执行情况，避免重复操作',link('jobs/review','核查任务'),true);
  if(missing)add(missing+' 台已登记设备未报到','请先核对原机的 Worker 启动情况，无需重复登记。',
    '<a id="cnMissingOverview" href="#connections/?state=missing">未报到设备 '+icon('next')+'</a>');
  const outages=outageRows()||[],down=outages.filter(r=>r.active).length;
  const repeats=outages.filter(r=>r.repeated&&!r.active&&!r.review?.acknowledged);
  if(down)add(down+' 台设备持续离线','未收到有效心跳，请核对设备与任务影响。恢复心跳后解除离线提醒。',
    '<a id="outageOverview" href="#connections/?state=outages">离线巡检 '+icon('next')+'</a>',true);
  if(repeats.length){
    const single=repeats.length===1?repeats[0]:null;
    const when=single?.review?'若无新中断，'+date(single.review.expiresAt)+' 自动移出':'近 24 小时内的恢复记录少于两次后自动移出';
    const message=single?single.id+' 近 24 小时中断 '+single.occurrences+' 次'+(single.n.online?'，心跳已恢复':'，当前离线'):'近 24 小时多次中断';
    add(repeats.length+' 台设备反复中断',message+'。'+when+'。'+(pool.demo?'':'可在离线巡检核对任务影响后标为已核对。'),
      '<a id="'+(down?'outageRepeatOverview':'outageOverview')+'" href="#connections/?state=repeated">核对中断 '+icon('next')+'</a>');
  }
  const unconfirmed=pool.workerConnections?.filter(row=>row.recoveredAt===null).length;
  if(unconfirmed)add(unconfirmed+' 台设备近期心跳被拒，恢复未确认','请核对被拒的 Worker。其他实例仍可能在线。',
    '<a id="cnOverview" href="#connections/?state=unconfirmed">接入诊断 '+icon('next')+'</a>');
  const late=pool.attention.late;
  if(late?.total)add('近 24 小时收到 '+late.total+' 次结果补传','最近收到于 '+lateTime(late.latestAt)+' · 补传不会自动结案',
    action('lateList','','补传结果'));
  const deliveries=pool.nodes.map(n=>n.delivery).filter(Boolean);
  const affected=deliveries.filter(d=>d.blocked || d.fault || d.pending);
  if(affected.length){
    const pending=deliveries.reduce((n,d)=>n+d.pending,0);
    const expired=deliveries.reduce((n,d)=>n+d.expired,0);
    const faults=deliveries.filter(d=>d.fault).length;
    const blocked=deliveries.filter(d=>d.fault || d.blocked).length;
    const notes=[pending+' 条待回传',blocked && blocked+' 台暂停接单',faults && faults+' 台故障',
      expired && '累计过期清理 '+expired+' 条',pool.nodes.length>deliveries.length && (pool.nodes.length-deliveries.length)+' 台状态未知'];
    add(affected.length+' 台执行机有回传积压或异常',notes.filter(Boolean).join(' · '),action('deliveryQueue','','查看回传'),!!blocked);
  }
  const impact=pool.attention.impact;
  if(impact?.nodes){
    const notes=[impact.review&&impact.review+' 项待核查',impact.replayed&&'近 24 小时 '+impact.replayed+' 次结果不明后重派',
      impact.running&&impact.running+' 项在途',impact.queued&&impact.queued+' 项指定排队'].filter(Boolean);
    add(impact.nodes+' 台设备有任务需要跟进',notes.join(' · '),action('impactList','','查看影响'),true);
  }
  const review=pool.evidence?.review;
  if(review?.operations)add(review.operations+' 项运维待核查','确认设备状态后再恢复接单',link('commands/review','查看运维'),true);
  if(queue.total)add(queue.total+' 项任务排队超过 '+queue.thresholdSeconds/60+' 分钟',
    '最长等待 '+elapsedLabel(pool.now,queue.oldestAt)+'，按本轮入队时间计算',action('waiting','','排队诊断'),true);
  if(isAdmin()&&approvalCount()){
    const first=pool.appApprovals[0]?.expiresAt;
    add(approvalCount()+' 项外部请求待审批',(first?'最早于 '+date(first)+' 到期。':'')+'请核对原文和授权范围',
      action('approvals','','审批中心'),first-pool.now<=600000);
  }
  const plans=pool.blueprintSummary;
  if(plans?.drift || plans?.unavailable)add('岗位方案需要核对',
    plans.assigned+' 个已关联智能体，'+plans.drift+' 个配置有偏差，'+plans.unavailable+' 个暂无法应用',
    action('blueprints','','查看方案'));
  if(operations.total)add(operations.total+' 项运维申请待审批','最早申请于 '+date(operations.oldestAt),link('commands/pending','查看申请'));
  if(!pool.demo && (backup.lastFailed||backup.overdue||(!backup.enabled&&pool.nodes.length))){
    const label=backup.schedule&&!backup.enabled?'调度端自动备份已关闭':backup.lastFailed?'最近一次快照失败':backup.overdue?'控制端快照缺少近期成功记录':'尚未启用控制端定时快照';
    add(label,backup.lastSuccess!==null?'最后成功时间 '+date(backup.lastSuccess):'尚无可确认的成功记录',
      action('snapshotInfo','','检查备份'),backup.lastFailed||backup.overdue);
  }
  if(isAdmin()){
    certificateNotice(add);
    const lapsed=pool.apps.filter(a=>expiryBand(a)==='lapsed');
    if(lapsed.length)add(lapsed.length+' 个应用令牌在过去 24 小时内过期','请核对调用方及已有工单',link('apps/?state=lapsed','到期巡检'),true);
    const soon=pool.apps.filter(a=>appStatus(a)==='active'&&a.expiresAt-pool.now<=3*86400000);
    if(soon.length){
      const first=soon.sort((a,b)=>a.expiresAt-b.expiresAt)[0];
      add(soon.length+' 个应用令牌将在 72 小时内到期',first.name+' · '+date(first.expiresAt)+' 到期',link('apps/?state=expiry','到期巡检'));
    }
  }
  const budget=pool.attention.budgets;
  if(budget && (budget.warning||budget.exceeded||budget.incomplete)){
    const notes=[budget.exceeded&&budget.exceeded+' 个部门达到预算',budget.warning&&budget.warning+' 个部门预警',
      budget.incomplete&&budget.incomplete+' 个部门用量不完整'].filter(Boolean);
    add(budget.month+' 部门预算提醒',notes.join(' · ')+'。仅提醒，不影响派单。',
      action('budgets','','查看预算'),!!budget.exceeded);
  }
  if(!entries.length)return '';
  return `<section class="panel duty" aria-labelledby="dutyTitle">
    <h2 id="dutyTitle">待处理</h2><ul>${entries.join('')}</ul></section>`;
}

function backupGuide(){
  const {backup}=pool.attention;
  info('检查控制端备份',`${infoRows({
    '定时快照':!backup.enabled?(backup.schedule?'已关闭':'未启用'):backup.schedule?.mode==='daily'?
      '每天 '+backup.schedule.at+' · '+backup.schedule.timeZone:'每 '+backup.intervalSeconds/60+' 分钟',
    '最近成功':backup.lastSuccess!==null?date(backup.lastSuccess):'无记录',
    '最近结果':backup.lastFailed?'失败':backup.overdue?'缺少近期成功记录':backup.lastSuccess!==null?'成功':'未知'
  })}
  <ol class="backupSteps"><li>联系控制端管理员，检查快照目录权限、磁盘空间和服务日志。</li>
    <li>核对控制端配置中的快照目录、周期与密钥托管。请勿通过工单或聊天传递密钥。</li>
    <li>按完整包中的 <code>docs/recovery.md</code> 验证机外副本，并在隔离目录演练恢复。</li></ol>
  <p>最近一次灾备恢复或清空定时快照后重新统计。启用定时快照后，若暂时没有成功记录或已超过两个周期，请检查。本页仅显示状态，完整恢复仍需演练。</p>
  ${canOpen('management')?'<a href="#management/backups">进入调度端备份与校验 ›</a>':''}`);
}

async function openWaiting(trail=[]){
  if(!canOperate())return;
  const after=trail.at(-1);
  info('长时间排队的任务','<p id="waitingLoad" role="status">正在读取队列…</p>');
  const marker=$('#waitingLoad');
  try{
    const batch=await request('queue'+(after?'?after='+encodeURIComponent(after):''));
    if(!marker.isConnected||!editor.open||!pool||!canOperate())return;
    const items=batch.jobs.map(j=>`<li>
      <div><strong>${esc(agentLabel(j))}</strong><span>已等 ${elapsedLabel(batch.now,j.updatedAt)}</span>
        <p>${esc(j.waitReason)}</p><small>${esc(j.id)}</small></div>
      ${button('diagnose',j.id,'诊断')}</li>`);
    info('长时间排队的任务',`<div class="queueSummary"><p>排队超过 ${batch.thresholdSeconds/60} 分钟 · 较早任务优先</p>
        <p>${clock(batch.now)} 读取</p></div>
      ${items.length?'<ul id="waitingList" class="waitingList">'+items.join('')+'</ul>':'<p>本页已没有长时间排队的任务。</p>'}
      <div class="queuePager">
        <button type="button" id="queueReload">刷新本页</button>
        ${trail.length?'<button type="button" id="queuePrev">上一页</button>':''}
        ${batch.nextAfter?'<button type="button" id="queueNext">下一页</button>':''}
      </div>`);
    $('#queueReload').onclick=()=>openWaiting(trail);
    $('#queuePrev')?.addEventListener('click',()=>openWaiting(trail.slice(0,-1)));
    $('#queueNext')?.addEventListener('click',()=>openWaiting([...trail,batch.nextAfter]));
    for(const el of document.querySelectorAll('#waitingList button'))el.onclick=event=>{
      event.stopPropagation();
      openDiagnostic(el.dataset.id,trail);
    };
  }catch(error){
    if(marker.isConnected && editor.open)marker.textContent=error.message||'队列读取失败，请关闭后重试';
  }
}

async function openDiagnostic(id,trail=null){
  if(!canOperate())return;
  $('#detail').close();
  info('派单诊断','<p id="diagnosisLoad" role="status">正在核对可用设备…</p>');
  const marker=$('#diagnosisLoad');
  const tools=`<div class="queuePager">
    ${trail?'<button type="button" id="queueBack">返回排队列表</button>':''}
    <button type="button" id="queueDetail">任务详情</button>
    <button type="button" id="queueRecheck">重新检查</button></div>`;
  try{
    const data=await request('jobs/'+encodeURIComponent(id)+'/diagnostics');
    if(!marker.isConnected||!editor.open||!pool||!canOperate())return;
    const ready=data.options.filter(n=>n.availability==='ready').length;
    const rules=[agentLabel(data),data.pin?'固定 '+data.pin:'',data.skill?'技能 '+data.skill:'',
      data.tag?'标签 '+data.tag:'',data.desktop?'独占桌面':''].filter(Boolean).join(' · ');
    const options=data.options.map(n=>`<li>
      <div><a href="#nodes/${encodeURIComponent(n.id)}">${esc(n.name?n.name+' · '+n.id:n.id)}</a>
        <p>${esc(n.candidate?'可选智能体 '+n.candidate+' · 设备并发 '+n.active+' / '+n.slots:n.reason)}</p></div>
      <span class="pill ${({ready:'online',busy:'queued',unavailable:'offline'})[n.availability]}">
        ${({ready:'可接单',busy:'繁忙',unavailable:'未匹配'})[n.availability]}</span></li>`);
    info('派单诊断',`<div class="queueSummary"><strong>${esc(rules)}</strong>
        <p>本轮等待 ${elapsedLabel(data.now,data.since)} · ${clock(data.now)} 检查</p></div>
      <div class="routeHealth"><b>${ready} / ${options.length} 台可接单</b><p>${esc(data.reason)}</p></div>
      ${tools}
      ${options.length?'<ul class="waitingList" id="candidateList">'+options.join('')+'</ul>':''}
      <p>仅列出任务授权和指定范围内的设备。这里显示检查时的情况，最终分配取决于领取顺序与实时负载。</p>`);
    for(const el of document.querySelectorAll('#candidateList a'))el.onclick=()=>editor.close();
  }catch(error){
    if(!marker.isConnected||!editor.open)return;
    info('派单诊断','<p role="status">'+esc(error.message||'加载失败，请重试')+'</p>'+tools);
  }
  $('#queueBack')?.addEventListener('click',()=>openWaiting(trail));
  $('#queueRecheck').onclick=()=>openDiagnostic(id,trail);
  $('#queueDetail').onclick=()=>{
    editor.close();
    selected={type:'job',id};
    showDetail();
  };
}
