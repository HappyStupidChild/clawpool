'use strict';

// The manager calls this on every poll. Keep the same controls while the
// administrator reads the guide, filters rows or confirms a specific file.
const backupViews=new WeakMap();
function renderManagedBackups(root,force=false){
  let session=backupViews.get(root);
  if(!pool||!isAdmin()||pool.demo){
    root.innerHTML='<p class="panel empty">备份中心仅供正式环境的管理员使用。</p>';
    return;
  }
  if(!session?.current()){
    session=managedBackupView(root);
    backupViews.set(root,session);
  }
  return session.refresh(force);
}

function managedBackupView(root){
  const owner=pool.user.id,token=activeToken;
  root.innerHTML=`<div id="mbPage">
    <section class="panel mbSummary" aria-label="调度端备份">
      <div class="mbTop">
        <div class="mbHeading"><span class="mbMark">${icon('certShield')}</span>
          <div><h2 id="mbTitle">正在读取备份状态</h2><p id="mbSummary">正在核对自动计划和加密快照。</p></div>
        </div>
        <div class="mbTools">
          <button id="mbBackup" type="button" class="primary" aria-describedby="mbPolicy" disabled>${icon('add')}立即备份</button>
        </div>
      </div>
      <div id="mbMetrics" class="mbMetrics" hidden></div>
      <p id="mbPolicy"></p>
      <div id="mbOutcome" role="status" hidden></div>
      <p id="mbError" role="alert" hidden></p>
    </section>
    <section id="mbPlanBox" class="panel" aria-labelledby="mbPlanTitle" hidden>
      <form id="mbPlan" novalidate>
        <div class="mbTop">
          <div class="mbHeading"><span class="mbMark">${icon('clock')}</span>
            <div><h2 id="mbPlanTitle">自动备份计划</h2><p id="mbCurrentPlan"></p></div>
          </div>
          <button type="button" id="mbSwitch" role="switch" aria-checked="false" aria-label="自动备份" aria-describedby="mbDraft">
            <span id="mbSwitchLabel"></span><span aria-hidden="true" class="mbTrack"></span>
          </button>
        </div>
        <fieldset id="mbSchedule" aria-label="计划设置" disabled>
          <label>执行方式
            <select id="mbMode"><option value="interval">按固定间隔</option><option value="daily">每天定时</option></select>
          </label>
          <label id="mbInterval">间隔分钟数
            <input id="mbMinutes" type="number" inputmode="numeric" min="1" max="10080" step="1" required autocomplete="off" aria-describedby="mbDraft">
          </label>
          <label id="mbTimeField" hidden>执行时间
            <input id="mbAt" type="time" step="60" required aria-describedby="mbDraft">
          </label>
          <label id="mbZoneField" hidden>执行时区<select id="mbTimeZone"></select></label>
        </fieldset>
        <div id="mbConflict" role="alert" hidden>
          <p>其他管理员已更新计划。请核对最新设置，再决定如何处理你的草稿。</p>
          <button type="button" id="mbMerge">保留我的改动并核对</button>
        </div>
        <div class="mbPlanFoot">
          <p id="mbDraft" role="status"></p>
          <div class="mbTools"><button type="button" id="mbReset">撤销更改</button>
            <button id="mbSave" class="primary" type="submit" disabled>保存计划</button></div>
        </div>
      </form>
    </section>
    <section class="panel mbDrill" id="mbDrill" aria-label="恢复演练与异机副本" hidden>
      <div class="mbTop"><div><h2>恢复演练与异机副本</h2><p id="mbReplica"></p></div>
        <div class="mbTools"><button type="button" id="mbDrillSwitch" role="switch" aria-checked="false">自动演练</button>
          <button type="button" id="mbRunDrill">立即演练</button></div></div>
      <p id="mbDrillPlan"></p>
      <div id="mbEvidence" role="status"></div>
      <details><summary>最近 10 次演练和备机准备</summary>
        <div id="mbDrillHistory"></div>
        <p>在调度主机配置专用挂载和存储标识。备机使用离线命令核对摘要和快照时间，隔离原调度端后恢复到新目录。恢复演练不会启动备用调度器。</p>
        <a href="https://github.com/HappyStupidChild/clawpool/blob/v1.0.0-rc.77/docs/recovery.md#恢复演练与异机副本" target="_blank" rel="noopener noreferrer">查看部署与接管步骤 ↗</a>
      </details>
    </section>
    <section class="panel mbInventory" aria-labelledby="mbInventoryTitle">
      <div class="mbListHead">
        <div><h2 id="mbInventoryTitle" tabindex="-1">本机加密快照</h2><p id="mbCount"></p></div>
        <div class="mbListTools">
          <label id="mbJump" hidden>跳页<select id="mbPageNumber" aria-label="跳转到快照页"></select></label>
          <label>本页编号<input type="search" id="mbFind" aria-label="按本页快照编号末八位搜索" placeholder="末八位" maxlength="8"
            spellcheck="false" autocomplete="off" autocapitalize="none"></label>
          <label>筛选本页
            <select id="mbFilter">
              <option value="all">全部</option><option value="pending">待校验</option>
              <option value="passed">校验通过</option><option value="failed">校验失败</option>
              <option value="manual">手动备份</option><option value="auto">自动与命令行</option>
            </select>
          </label>
        </div>
        <p id="mbVerification" role="status" hidden></p>
      </div>
      <div id="mbList" aria-live="off"></div>
      <div id="mbPager" hidden>
        <button id="mbPrev" type="button">上一页</button>
        <span id="mbPageInfo"></span>
        <button id="mbNext" type="button">下一页</button>
      </div>
    </section>
    <details class="panel" id="mbGuide">
      <summary>如何保管机外副本、校验和恢复？</summary>
      <ol>
        <li>本机快照包括调度数据库里的任务、上传文件、成员和审计记录。请另行备份部署配置、证书、外部服务和各台 Mac 的 OpenClaw 工作区。</li>
        <li>仅将已完成的 <code>.cps</code> 文件复制到受控的机外存储。把对应的 <code>SNAPSHOT_KEY</code> 独立托管，切勿放在同一处或发到聊天中。</li>
        <li>删除本机快照前，请确认有可用的机外副本。本页只校验本机快照。按 <code>docs/recovery.md</code> 在隔离环境校验机外副本并恢复到全新目录，核对任务和凭据后再决定是否切换。</li>
      </ol>
    </details>
    <dialog id="mbDialog" aria-labelledby="mbDecision" aria-describedby="mbExplain">
      <h2 id="mbDecision"></h2><p id="mbExplain"></p>
      <div id="mbLastWarning" role="alert" hidden>
        <strong>这是最后一份本机快照</strong>
        <p>删除后，当前密钥下将没有可用的本机恢复点。请先确认机外备份可用。</p>
        <label id="mbAckLabel" hidden><input type="checkbox" id="mbAcknowledge">我确认要删除最后一份快照，并了解无法撤销。</label>
      </div>
      <p id="mbDecisionError" role="alert" hidden></p>
      <div class="dialogFoot"><button type="button" id="mbCancel">取消</button>
        <button type="button" id="mbConfirm" class="primary"></button></div>
    </dialog>
  </div>`;
  const view=root.firstElementChild;
  const el=id=>view.querySelector('#mb'+id);
  const dialog=el('Dialog'),confirm=el('Confirm'),cancel=el('Cancel'),filter=el('Filter');
  const current=()=>view.isConnected&&view.parentNode===root&&page==='management'&&
    location.hash==='#management/backups'&&pool?.user.id===owner&&isAdmin()&&!pool.demo&&
    activeToken===token&&sessionStorage.getItem(tokenKey)===token;
  const online=()=>current()&&$('#warning').hidden;
  let data=null,requestSeq=0,reading=false,writing=false,decision=null,timer,previousRows='',readFailed=false;
  let basePlan=null,blockedUntilRead=false,requestedPage=1,notice='';
  const bytes=formatSize;
  const when=ms=>ms==null?'暂无记录':date(ms);
  const checkOf=item=>item.failedAt!=null?'failed':item.verifiedAt!=null?'passed':'pending';
  // The manual snapshot may be on a different page when it gets replaced.
  const priorManual=()=>data.manual??itemFor(data.manualId);
  const onlyVerified=item=>item&&checkOf(item)==='passed'&&(data.verification?data.verification.passed===1:
    data.pages===1&&data.items.every(row=>row.id===item.id||checkOf(row)!=='passed'));
  const checkNames={pending:'待校验',failed:'校验失败',passed:'校验通过'};
  const receiptKey=task=>task?JSON.stringify([task.id,task.startedAt,task.finishedAt]):'';
  const operation=t=>t.action==='drill'?'恢复演练':t.action==='verify'?'校验':t.automatic?'自动备份':'手动备份';
  const itemFor=id=>data?.items.find(row=>row.id===id);
  const lock=()=>!online()||!data?.configured||!data.available||!!data.active||writing||blockedUntilRead;
  const cooldown=at=>at!=null&&data.now<at;
  const blocked=id=>lock()||(id?!itemFor(id)||cooldown(itemFor(id).verifyAllowedAt):cooldown(data.backupAllowedAt));
  const deleteBlocked=item=>lock()||!item||!/^[a-f0-9]{32}$/.test(item.revision);
  const text=(key,value)=>{
    const node=el(key);
    node.hidden=!value;
    if(node.textContent!==value)node.textContent=value;
  };

  const localZone=Intl.DateTimeFormat().resolvedOptions().timeZone;
  const zones=el('TimeZone');
  const choices=new Set();
  function addZone(zone){
    if(!zone||choices.has(zone))return;
    choices.add(zone);
    const alias={'Asia/Shanghai':'上海 · Asia/Shanghai',UTC:'协调世界时 · UTC'}[zone];
    zones.add(new Option((alias||zone)+(zone===localZone?'（本机）':''),zone));
  }
  ['Asia/Shanghai','UTC',localZone,...Intl.supportedValuesOf?.('timeZone')??[]].forEach(addZone);
  const planLabel=plan=>plan.mode==='daily'?'每天 '+plan.at+' · '+plan.timeZone:'每 '+plan.minutes+' 分钟';
  const nextLabel=d=>{
    if(!d.enabled||d.nextAt==null)return '当前无下次执行时间';
    if(d.schedule?.mode!=='daily')return '下次预计 '+when(d.nextAt);
    const zone=d.schedule.timeZone;
    try{
      return '下次 '+new Intl.DateTimeFormat('zh-CN',{timeZone:zone,hourCycle:'h23',
        month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}).format(d.nextAt)+' · '+zone;
    }catch{return '下次预计 '+when(d.nextAt)+'（本机）'}
  };
  const planFields=['enabled','mode','minutes','at','timeZone'];
  const samePlan=(a,b)=>a.revision===b.revision&&planFields.every(k=>a[k]===b[k]);
  function setPlan(schedule,draft=schedule){
    basePlan={...schedule};
    el('Switch').setAttribute('aria-checked',String(draft.enabled));
    el('Mode').value=draft.mode;
    el('Minutes').value=draft.minutes||'';
    el('At').value=draft.at;
    addZone(draft.timeZone);
    zones.value=draft.timeZone;
  }
  function draftPlan(){
    return {revision:basePlan.revision,enabled:el('Switch').getAttribute('aria-checked')==='true',
      mode:el('Mode').value,minutes:Number(el('Minutes').value),at:el('At').value,timeZone:zones.value};
  }
  const invalidMinutes=v=>!Number.isInteger(v)||v<1||v>10080;
  const invalidTime=v=>!/^([01]\d|2[0-3]):[0-5]\d$/.test(v);
  function planPayload(){
    const draft=draftPlan();
    if(draft.mode==='interval'&&invalidTime(draft.at))draft.at=basePlan.at;
    if(draft.mode==='daily'&&invalidMinutes(draft.minutes))draft.minutes=basePlan.minutes;
    return draft;
  }
  function syncPlan(){
    const saved=data?.schedule;
    // Never repaint a draft from a polled response. A changed revision needs
    // explicit reconciliation before another save can be submitted.
    if(saved&&(!basePlan||(!samePlan(basePlan,saved)&&samePlan(basePlan,draftPlan()))))setPlan(saved);
    el('PlanBox').hidden=!basePlan||!!data&&!data.configured;
    if(!basePlan)return;
    const draft=draftPlan(),daily=draft.mode==='daily',dirty=!samePlan(basePlan,draft);
    const conflict=!!saved&&!samePlan(saved,basePlan);
    const invalid=daily?invalidTime(draft.at):invalidMinutes(draft.minutes);
    const locked=!saved||!online()||writing||blockedUntilRead||!data.configured;
    el('Switch').disabled=el('Schedule').disabled=locked;
    el('Interval').hidden=daily;
    el('TimeField').hidden=el('ZoneField').hidden=!daily;
    el('Schedule').dataset.mode=draft.mode;
    el('Conflict').hidden=!conflict;
    el('Merge').disabled=locked;
    el('Reset').disabled=locked||!dirty;
    el('Save').disabled=locked||conflict||invalid||samePlan(basePlan,planPayload());
    text('Reset',conflict?'载入最新计划':'撤销更改');
    text('CurrentPlan',saved?(saved.enabled?'当前已开启 · ':'当前已关闭 · ')+planLabel(saved):'正在等待最新计划');
    text('SwitchLabel',draft.enabled?'开启':'关闭');
    const hint=invalid?(daily?'请选择执行时间。':'请输入 1 到 10080 之间的整数分钟数。'):
      conflict?'计划有更新。请先处理草稿。':!saved?'草稿已保留，请恢复连接后核对。':
      dirty?'尚未保存。'+(draft.enabled?'确认后将按新计划执行。':'关闭后仍可手动备份、校验和删除。'):
      '保存并确认后生效。'+(daily?'按所选时区执行。':'从保存时刻重新计算间隔。');
    el('Draft').dataset.tone=invalid?'error':dirty?'warn':'';
    text('Draft',hint);
  }
  function pageControls(){
    const show=!!data?.available&&data.pages>1;
    el('Pager').hidden=el('Jump').hidden=!show;
    if(!show)return;
    text('PageInfo',data.page+' / '+data.pages);
    const select=el('PageNumber');
    if(select.options.length!==data.pages){
      select.replaceChildren(...Array.from({length:data.pages},(_,i)=>new Option((i+1)+' / '+data.pages,i+1)));
    }
    select.value=String(data.page);
    select.disabled=writing||blockedUntilRead;
    el('Prev').disabled=select.disabled||data.page===1;
    el('Next').disabled=select.disabled||data.page>=data.pages;
  }
  function renderRows(){
    pageControls();
    if(!data?.configured||!data.available){
      previousRows='';
      el('List').replaceChildren();
      text('Verification','');
      filter.disabled=el('Find').disabled=true;
      return;
    }
    filter.disabled=el('Find').disabled=false;
    const suffix=el('Find').value.trim().toLowerCase();
    const rows=data.items.filter(item=>['all',checkOf(item),item.manual?'manual':'auto'].includes(filter.value)&&
      item.id.slice(-8).includes(suffix));
    const checked=data.items.filter(item=>checkOf(item)==='passed');
    const passed=data.verification?.passed??checked.length;
    const failed=data.verification?.failed??data.items.filter(item=>checkOf(item)==='failed').length;
    const pending=data.verification?.pending??(data.items.length-passed-failed);
    const newest=data.verification?.newest??checked[0]?.createdAt;
    const firstFailed=data.verification?.firstFailedPage;
    el('Verification').dataset.failed=String(!!failed);
    text('Verification',data.items.length?(data.pages>1&&!data.verification?'本页':'本机')+
      '校验通过 '+passed+' 份 · 待校验 '+pending+' 份 · 失败 '+failed+' 份。'+
      (newest?'已通过校验的最新快照创建于 '+when(newest)+'。':'请先校验一份快照，确认有可用的恢复点。')+
      (failed?(firstFailed&&firstFailed!==data.page?'请到第 '+firstFailed+' 页查看失败记录。':'')+'请保留失败的原文件并核对密钥。':''):'');
    text('Count',data.pages>1?'共 '+data.count+' 份，第 '+data.page+' / '+data.pages+' 页。本页显示 '+rows.length+' / '+data.items.length+' 份。':
      '当前密钥下共 '+data.count+' 份，显示 '+rows.length+' 份。');
    const html=rows.map(item=>{
      const state=checkOf(item),at=item.failedAt??item.verifiedAt;
      const busy=data.active?.action==='verify'&&data.active.id===item.id;
      const wait=cooldown(item.verifyAllowedAt);
      const title=busy?'正在校验':wait?'稍后校验':state==='pending'?'校验':'再次校验';
      return `<li class="mbRow">
        <div class="mbName"><span class="mbFile">${icon('file')}</span>
          <div><strong>${esc(when(item.createdAt))}</strong>
            <small>${item.manual?'手动':'自动或命令行'} · ${esc(bytes(item.bytes))} · <code>${esc(item.id.slice(-8))}</code></small></div>
        </div>
        <div class="mbCheck"><strong data-check="${state}"><span class="dot"></span>${checkNames[state]}</strong>
          <small>${at!=null?esc(when(at)):'尚未检查此副本'}</small>
          ${wait&&!busy?`<small>可再次校验时间 ${esc(when(item.verifyAllowedAt))}</small>`:''}</div>
        <div class="mbRowActions">
          <button type="button" data-mb-verify="${esc(item.id)}" ${blocked(item.id)?'disabled':''}
            aria-label="${title} ${esc(when(item.createdAt))} 的快照"${wait?' title="可再次校验时间 '+esc(when(item.verifyAllowedAt))+'"':''}>${title}</button>
          <button type="button" data-mb-delete="${esc(item.id)}" ${deleteBlocked(item)?'disabled':''}
            aria-label="删除 ${esc(when(item.createdAt))} 的快照 ${esc(item.id.slice(-8))}">删除</button>
        </div>
      </li>`;
    }).join('');
    const result=html?'<ul>'+html+'</ul>':'<p class="mbEmpty">'+
      (data.items.length?'本页没有符合筛选条件的快照。':'当前没有加密快照。可点击「立即备份」创建一份。')+'</p>';
    if(previousRows===result)return;
    const focus=document.activeElement?.dataset;
    el('List').innerHTML=result;
    previousRows=result;
    if(focus?.mbVerify)view.querySelector('[data-mb-verify="'+CSS.escape(focus.mbVerify)+'"]')?.focus({preventScroll:true});
    if(focus?.mbDelete)view.querySelector('[data-mb-delete="'+CSS.escape(focus.mbDelete)+'"]')?.focus({preventScroll:true});
  }
  function showDrill(d){
    const cfg=d?.drill;
    el('Drill').hidden=!cfg;
    if(!cfg)return;
    const last=cfg.items[0],running=d.active?.action==='drill';
    const stages={ok:'通过',local:'本机恢复检查失败',replica:'挂载副本验证失败',
      timeout:'演练超时',running:'演练中',interrupted:'演练中断'};
    const evidence=row=>when(row.finishedAt??row.startedAt)+' · '+(row.replica?'挂载副本':'本机')+' · '+
      (stages[row.stage]||'待核查')+' · 快照 '+row.source.slice(-8)+
      (row.stage==='ok'?' · 隔离 '+row.jobs+' 项任务、'+row.operations+' 项运维':'');
    text('Replica',cfg.replica?'已配置挂载副本，每次演练会同步加密文件并回读验证。':'仅本机演练，尚未配置异机存储。');
    text('DrillSwitch',cfg.enabled?'自动演练已开启':'自动演练已关闭');
    el('DrillSwitch').setAttribute('aria-checked',String(cfg.enabled));
    el('DrillSwitch').disabled=lock();
    const cooling=last&&cooldown(last.startedAt+30000);
    el('RunDrill').disabled=lock()||d.page!==1||!d.items[0]||!!cooling;
    text('DrillPlan',(cfg.enabled?'每次控制台手动或定时备份完成后自动演练。':'可手动演练最近一次快照。')+
      (d.page!==1?'请切回第一页后操作。':cooling?'可再次演练时间为 '+when(last.startedAt+30000)+'。':'')+
      (cfg.last?' 最近通过的快照生成于 '+when(cfg.last.createdAt)+'。':''));
    el('Evidence').dataset.failed=String(!!last&&!['ok','running'].includes(last.stage));
    text('Evidence',running?'正在独立目录还原并核对隔离状态…':last?evidence(last):'暂无演练记录');
    const history=cfg.items.map(row=>'<p>'+esc(evidence(row))+'</p>').join('');
    if(el('DrillHistory').innerHTML!==history)el('DrillHistory').innerHTML=history;
  }
  async function changeDrill(policy){
    const cfg=data?.drill;
    if(!cfg||lock()||el(policy?'DrillSwitch':'RunDrill').disabled)return;
    const item=data.items[0];
    const question=policy?(cfg.enabled?'关闭自动演练？本机备份计划保持原样。':'开启备份后自动演练？'):
      '立即演练 '+when(item.createdAt)+' 的加密快照？';
    if(!window.confirm(question+(cfg.replica&&(!policy||!cfg.enabled)?' 加密文件会写入已配置的挂载目录。':'')+
      ' 不覆盖线上数据库，不启动其他调度器。')||!online())return;
    writing=true;present();
    try{
      await request('snapshots/'+(policy?'drill-policy':'drill'),policy?{enabled:!cfg.enabled,revision:cfg.revision}:{id:item.id});
      if(current())toast(policy?'自动演练设置已保存':'恢复演练已提交');
    }catch(e){
      if(current())toast(e.status?e.message:'请刷新核对演练状态');
    }finally{
      writing=false;
      if(current()){blockedUntilRead=true;present();await read(true);}
    }
  }
  el('DrillSwitch').onclick=()=>changeDrill(true);
  el('RunDrill').onclick=()=>changeDrill(false);
  function present(){
    const d=data;
    let tone='ok',title='自动备份正常',intro='';
    if(!online()||!d){
      tone='unknown';title=online()?'无法读取快照':'同步中断';
      intro='已停用管理操作。请恢复连接后重新读取。';
    }else if(!d.configured){
      tone='unknown';title='尚未启用自动快照';
      intro='请在调度端配置 SNAPSHOT_DIR 和 SNAPSHOT_KEY，并在维护窗口重新启动调度服务。';
    }else if(!d.available){
      tone='error';title='快照目录不可用';intro='请检查目录权限、磁盘和持久卷，恢复后再刷新。';
    }else if(!d.enabled){
      tone='unknown';title='自动备份已关闭';intro='仍可手动创建、校验和删除本机快照。';
    }else if(d.lastFailed){
      tone='error';title='最近一次自动备份失败';intro='请核对存储空间、权限和调度端日志，确认下次自动备份成功。';
    }else if(d.active?.automatic&&!d.lastSuccess){
      tone='unknown';title='首次自动备份进行中';intro='完成后会自动显示本机快照。';
    }else if(d.overdue){
      tone='warn';title='自动备份超过预期时间';
      intro='请检查调度服务和快照目录。手动备份不会清除自动备份告警。';
    }else if(!d.autoCount){
      tone='unknown';title='等待下次自动备份';intro='未找到定时快照。现在也可以手动备份。';
    }else if(d.verification?.failed||d.items.some(item=>item.failedAt!=null)){
      tone='error';title='有快照校验失败';
      intro=(d.verification?.firstFailedPage&&d.verification.firstFailedPage!==d.page?'请到第 '+d.verification.firstFailedPage+' 页':'请在本页')+'筛选「校验失败」并保留原文件，核对密钥和其他副本。';
    }else{
      intro='最近一次成功于 '+when(d.lastSuccess)+'。';
    }
    view.dataset.tone=tone;
    text('Title',title);text('Summary',intro);
    const ready=d?.configured&&d.available;
    el('Metrics').hidden=!ready;
    if(ready){
      const metric=(label,value,note)=>'<div><span>'+esc(label)+'</span><strong>'+esc(value)+'</strong><small>'+esc(note)+'</small></div>';
      el('Metrics').innerHTML=metric('自动计划',d.enabled&&d.schedule?(d.schedule.mode==='daily'?'每天 '+d.schedule.at:planLabel(d.schedule)):'已关闭',nextLabel(d))+
        metric('本机快照',d.count+' 份','合计 '+bytes(d.bytes))+
        metric('磁盘可用空间',bytes(d.freeBytes),'备份需预留临时空间');
    }
    text('Policy',ready?'定时和命令行快照合计保留最近 '+d.keep+' 份。后台手动快照单独保留最新 1 份。'+
      (cooldown(d.backupAllowedAt)?'下次可手动备份时间为 '+when(d.backupAllowedAt)+'。':''):'');
    text('Count',ready?'':'当前无法列出副本。');
    showDrill(d);
    el('Backup').disabled=blocked();
    const task=d?.active,last=d?.last;
    if(notice&&(task||!ready||!blockedUntilRead&&receiptKey(last)!==notice.prior))notice='';
    const receipt=last&&!last.automatic?operation(last)+(last.ok?'成功':'失败')+
      (last.id?' · 编号末八位 '+last.id.slice(-8):'')+' · '+when(last.finishedAt)+
      (last.ok?'':last.action==='verify'?'。请保留原文件，核对密钥并校验其他副本。':'。请核对存储空间和目录权限。'):'';
    el('Outcome').dataset.result=task?'busy':receipt&&!last.ok?'error':'ok';
    text('Outcome',task?operation(task)+'进行中，开始于 '+when(task.startedAt)+'。':
      [notice?.message,notice&&blockedUntilRead?'':receipt].filter(Boolean).join(' '));
    syncPlan();
    renderRows();
    if(dialog.open&&!writing&&decision&&!sameTarget()){
      confirm.disabled=true;
      text('DecisionError','快照或连接状态已变化，请关闭后重新选择。');
    }
  }
  function unavailable(){
    requestSeq++;reading=false;
    clearTimeout(timer);
    data=null;
    if(dialog.open)dialog.close();
    text('Error','');
    present();
  }
  async function read(force=false){
    if(!current())return;
    if(!online()){unavailable();return}
    if(writing||reading&&!force)return;
    clearTimeout(timer);
    const seq=++requestSeq;
    reading=true;
    try{
      const response=await request('snapshots'+(requestedPage>1?'?page='+requestedPage:''));
      if(!current()||seq!==requestSeq)return;
      if(!online()){unavailable();return}
      if(readFailed){text('Error','');readFailed=false}
      blockedUntilRead=false;
      requestedPage=response.page;
      data=response;
      present();
      if(data.active)timer=setTimeout(()=>read(),1000);
    }catch(error){
      if(!current()||seq!==requestSeq)return;
      readFailed=true;
      data=null;
      present();
      text('Error',error.status?error.message:'未收到快照清单，请刷新重试。');
    }finally{
      if(seq===requestSeq)reading=false;
    }
  }
  function sameTarget(){
    if(!decision||!online())return false;
    const {action,id}=decision;
    if(action==='schedule')return !el('Save').disabled&&samePlan(decision.plan,planPayload())&&
      data?.schedule?.revision===decision.plan.revision;
    if(action==='backup')return !blocked()&&decision.prior===data.manualId&&decision.priorCheck===copyStatus(priorManual());
    const item=itemFor(id);
    if(!item||item.revision!==decision.revision)return false;
    if(action==='delete')return !deleteBlocked(item)&&decision.lastCopy===(data.count===1)&&decision.priorCheck===copyStatus(item);
    return !blocked(id);
  }
  function copyStatus(item){
    return item?[item.revision,checkOf(item),onlyVerified(item)].join('/'):'';
  }
  function ask(action,id){
    if(!online()||dialog.open||writing)return;
    const item=id?itemFor(id):null;
    decision={action,id,revision:item?.revision};
    let title,message,label;
    if(action==='schedule'){
      if(el('Save').disabled)return;
      const draft=planPayload();
      decision.plan=draft;
      title=draft.enabled?'保存自动备份计划？':basePlan.enabled?'关闭自动备份？':'保存计划并保持关闭？';
      message=draft.enabled?'确认后将按「'+planLabel(draft)+'」执行。'+
        (draft.mode==='daily'?'下次执行从此时往后的首个计划时间开始。':'从保存时刻起重新计算间隔。'):
        (basePlan.enabled?'将关闭自动备份，':'自动备份将保持关闭，')+
        '保留「'+planLabel(draft)+'」设置和已有快照。仍可手动备份、校验和删除。';
      message+='正在执行的任务不受影响。';
      label=draft.enabled||!basePlan.enabled?'确认保存':'确认关闭';
    }else if(action==='backup'){
      if(blocked())return;
      decision.prior=data.manualId;
      const prior=priorManual();
      decision.priorCheck=copyStatus(prior);
      title='立即创建加密快照？';
      message=(data.manualId?'完成后会替换上一份后台手动快照，编号末八位 '+data.manualId.slice(-8)+'。':'')+
        (onlyVerified(prior)?'这是当前唯一通过校验的本机快照，请先保留机外副本。':'')+
        '自动计划和定时保留份数保持不变。两次手动备份至少间隔 5 分钟。';
      label='确认备份';
    }else if(action==='delete'){
      if(deleteBlocked(item))return;
      decision.lastCopy=data.count===1;
      decision.priorCheck=copyStatus(item);
      title='删除本机快照？';
      message='即将永久删除 '+when(item.createdAt)+' 创建的'+(item.manual?'手动':'定时或命令行')+
        '快照，大小 '+bytes(item.bytes)+'，编号末八位 '+item.id.slice(-8)+'，'+checkNames[checkOf(item)]+'。'+
        (!decision.lastCopy&&onlyVerified(item)?'这是当前唯一通过校验的本机快照，请先校验其他副本。':'')+
        '此操作不可恢复，不影响正在使用的数据库。';
      label=decision.lastCopy?'继续核对':'确认删除';
    }else{
      if(!item||blocked(id))return;
      title='校验这份快照？';
      message='将校验 '+when(item.createdAt)+' 的副本（'+bytes(item.bytes)+'），在私有临时目录中验证文件认证、数据库完整性与外键。不会替换或切换当前数据库。';
      label='确认校验';
    }
    dialog.dataset.action=action;
    el('LastWarning').hidden=!decision.lastCopy;
    el('AckLabel').hidden=true;
    el('Acknowledge').checked=false;
    text('Decision',title);
    text('Explain',message);
    text('DecisionError','');
    text('Confirm',label);
    confirm.disabled=cancel.disabled=false;
    dialog.showModal();
    cancel.focus();
  }
  async function apply(){
    if(!current()||writing||!dialog.open||!sameTarget()||confirm.disabled)return;
    const {action,id,lastCopy,revision,plan}=decision;
    if(lastCopy){
      if(el('AckLabel').hidden){
        el('AckLabel').hidden=false;
        text('Decision','确认删除最后一份快照？');
        text('Confirm','删除最后一份');
        confirm.disabled=true;
        el('Acknowledge').focus();
        return;
      }
      if(!el('Acknowledge').checked)return;
    }
    const body=action==='delete'?{id,revision,confirm:true,lastCopy}:action==='schedule'?plan:id?{id}:{};
    writing=true;
    requestSeq++;
    reading=false;
    clearTimeout(timer);
    confirm.disabled=cancel.disabled=el('Acknowledge').disabled=true;
    text('Error','');
    notice='';
    present();
    try{
      const result=await request('snapshots/'+action,body);
      if(!current())return;
      if(action==='schedule'){
        setPlan(result);
        toast(result.enabled?'已保存自动备份计划。':'计划已保存，自动备份已关闭。');
      }else if(action==='delete'){
        notice={message:'已删除编号末八位为 '+id.slice(-8)+' 的本机快照。',
          prior:data?.last?.id===id?'':receiptKey(data?.last)};
        toast('快照已删除。');
      }else if(online()&&data){
        data.active=result;
        if(action==='backup')requestedPage=1;
      }
    }catch(error){
      if(current()){
        const message=error.status?error.message:'未收到操作回执，请先刷新核对结果，避免重复提交。';
        text('Error',message);
        toast(message);
      }
    }finally{
      writing=false;
      if(current()){
        el('Acknowledge').disabled=false;
        if(dialog.open)dialog.close();
        blockedUntilRead=true;
        if(!online())unavailable();
        else{present();await read(true)}
      }
    }
  }
  async function showPage(n){
    if(!online()||!data||writing||blockedUntilRead||!Number.isInteger(n)||n<1||n>data.pages)return;
    requestedPage=n;
    blockedUntilRead=true;
    present();
    await read(true);
    if(current()&&data){
      el('InventoryTitle').focus({preventScroll:true});
      el('InventoryTitle').scrollIntoView({block:'start'});
    }
  }
  el('Prev').onclick=()=>showPage(data?.page-1);
  el('Next').onclick=()=>showPage(data?.page+1);
  el('PageNumber').onchange=e=>showPage(Number(e.target.value));
  el('Plan').oninput=el('Plan').onchange=syncPlan;
  el('Plan').onsubmit=e=>{e.preventDefault();ask('schedule')};
  el('Switch').onclick=e=>{
    const button=e.currentTarget;
    button.setAttribute('aria-checked',String(button.getAttribute('aria-checked')!=='true'));
    syncPlan();
  };
  el('Reset').onclick=()=>{
    if(!data?.schedule)return;
    setPlan(data.schedule);
    text('Error','');
    syncPlan();
  };
  el('Merge').onclick=()=>{
    if(!data?.schedule)return;
    const draft=draftPlan(),merged={...data.schedule};
    for(const key of planFields)if(draft[key]!==basePlan[key])merged[key]=draft[key];
    setPlan(data.schedule,merged);
    text('Error','');
    syncPlan();
  };
  filter.onchange=renderRows;
  el('Find').oninput=renderRows;
  el('Backup').onclick=()=>ask('backup');
  el('List').onclick=e=>{
    const button=e.target.closest('[data-mb-verify],[data-mb-delete]');
    if(!button||button.disabled)return;
    const {mbVerify,mbDelete}=button.dataset;
    ask(mbDelete?'delete':'verify',mbDelete||mbVerify);
  };
  confirm.onclick=apply;
  el('Acknowledge').onchange=e=>{
    confirm.disabled=!e.target.checked||!sameTarget()||!el('DecisionError').hidden;
  };
  cancel.onclick=()=>dialog.close();
  dialog.oncancel=e=>{if(writing)e.preventDefault()};
  dialog.onclose=()=>{if(!dialog.open)decision=null};
  return {current,refresh:force=>{
    if(force&&!writing)text('Error','');
    return read(force);
  }};
}
