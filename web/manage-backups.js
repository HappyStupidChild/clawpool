'use strict';

// The manager calls this on every poll. Keep the same controls while the
// administrator reads the guide, filters rows or confirms a specific file.
const backupViews=new WeakMap();
function renderManagedBackups(root){
  let session=backupViews.get(root);
  if(!pool||!isAdmin()||pool.demo){
    root.innerHTML='<p class="panel empty">备份中心仅供正式环境的管理员使用。</p>';
    return;
  }
  if(!session?.current()){
    session=managedBackupView(root);
    backupViews.set(root,session);
  }
  session.refresh();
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
          <button id="mbRefresh" type="button">${icon('refresh')}刷新</button>
          <button id="mbBackup" type="button" class="primary" aria-describedby="mbPolicy" disabled>${icon('add')}立即备份</button>
        </div>
      </div>
      <div id="mbMetrics" class="mbMetrics" hidden></div>
      <p id="mbPolicy"></p>
      <div id="mbOutcome" role="status" hidden></div>
      <p id="mbError" role="alert" hidden></p>
    </section>
    <section class="panel mbInventory" aria-labelledby="mbInventoryTitle">
      <div class="mbListHead">
        <div><h2 id="mbInventoryTitle">本机加密快照</h2><p id="mbCount"></p></div>
        <label>筛选快照
          <select id="mbFilter">
            <option value="all">全部</option><option value="pending">待校验</option>
            <option value="passed">校验通过</option><option value="failed">校验失败</option>
            <option value="manual">手动备份</option><option value="auto">自动与命令行</option>
          </select>
        </label>
      </div>
      <div id="mbList" aria-live="off"></div>
    </section>
    <details class="panel" id="mbGuide">
      <summary>如何保管机外副本、校验和恢复？</summary>
      <ol>
        <li>本机快照包括调度数据库里的任务、上传文件、成员和审计记录。请另行备份部署配置、证书、外部服务和各台 Mac 的 OpenClaw 工作区。</li>
        <li>仅将已完成的 <code>.cps</code> 文件复制到受控的机外存储。把对应的 <code>SNAPSHOT_KEY</code> 独立托管，切勿放在同一处或发到聊天中。</li>
        <li>本页只校验本机副本。按 <code>docs/recovery.md</code> 在隔离环境校验机外副本并恢复到全新目录，核对任务和凭据后再决定是否切换。此处不提供删除或覆盖生产库的操作。</li>
      </ol>
    </details>
    <dialog id="mbDialog" aria-labelledby="mbDecision" aria-describedby="mbExplain">
      <h2 id="mbDecision"></h2><p id="mbExplain"></p><p id="mbDecisionError" role="alert" hidden></p>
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
  const bytes=n=>{
    if(n==null)return '未读取';
    const i=n>0?Math.min(4,Math.floor(Math.log(n)/Math.log(1024))):0;
    return (n/1024**i).toLocaleString('zh-CN',{maximumFractionDigits:1})+' '+['B','KiB','MiB','GiB','TiB'][i];
  };
  const when=ms=>ms==null?'暂无记录':date(ms);
  const checkOf=item=>item.failedAt!=null?'failed':item.verifiedAt!=null?'passed':'pending';
  const operation=t=>t.action==='verify'?'校验':t.automatic?'自动备份':'手动备份';
  const itemFor=id=>data?.items.find(row=>row.id===id);
  const lock=()=>!online()||!data?.enabled||!data.available||!!data.active||writing;
  const cooldown=at=>at!=null&&data.now<at;
  const blocked=id=>lock()||(id?!itemFor(id)||cooldown(itemFor(id).verifyAllowedAt):cooldown(data.backupAllowedAt));
  const text=(key,value)=>{
    const node=el(key);
    node.hidden=!value;
    if(node.textContent!==value)node.textContent=value;
  };
  function renderRows(){
    if(!data||!data.enabled||!data.available){
      previousRows='';
      el('List').replaceChildren();
      filter.disabled=true;
      return;
    }
    filter.disabled=false;
    const rows=data.items.filter(item=>['all',checkOf(item),item.manual?'manual':'auto'].includes(filter.value));
    text('Count',data.count>data.items.length?'共 '+data.count+' 份，显示最新 '+data.items.length+' 份中的 '+rows.length+' 份':
      '当前密钥下共 '+data.count+' 份，显示 '+rows.length+' 份。');
    const names={pending:'待校验',failed:'校验失败',passed:'校验通过'};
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
        <div class="mbCheck"><strong data-check="${state}"><span class="dot"></span>${names[state]}</strong>
          <small>${at!=null?esc(when(at)):'尚未检查此副本'}</small></div>
        <button type="button" data-mb-verify="${esc(item.id)}" ${blocked(item.id)?'disabled':''}
          aria-label="${title} ${esc(when(item.createdAt))} 的快照"${wait?' title="可再次校验时间 '+esc(when(item.verifyAllowedAt))+'"':''}>${title}</button>
      </li>`;
    }).join('');
    const result=html?'<ul>'+html+'</ul>':'<p class="mbEmpty">'+
      (data.items.length?'没有符合筛选条件的快照。':'还没有可用的加密快照，请核对自动任务和存储目录。')+'</p>';
    if(previousRows===result)return;
    const focus=document.activeElement?.dataset.mbVerify;
    el('List').innerHTML=result;
    previousRows=result;
    if(focus)view.querySelector('[data-mb-verify="'+focus+'"]')?.focus({preventScroll:true});
  }
  function present(){
    const d=data;
    let tone='ok',title='自动备份正常',intro='';
    if(!online()||!d){
      tone='unknown';title=online()?'无法读取快照':'同步中断';
      intro='已停用备份和校验操作。请恢复连接后重新读取。';
    }else if(!d.enabled){
      tone='unknown';title='尚未启用自动快照';
      intro='请在调度端配置 SNAPSHOT_DIR 和 SNAPSHOT_KEY，并在维护窗口重新启动调度服务。';
    }else if(!d.available){
      tone='error';title='快照目录不可用';intro='请检查目录权限、磁盘和持久卷，恢复后再刷新。';
    }else if(d.lastFailed){
      tone='error';title='最近一次自动备份失败';intro='请核对存储空间、权限和调度端日志，确认下次自动备份成功。';
    }else if(d.active?.automatic&&!d.lastSuccess){
      tone='unknown';title='首次自动备份进行中';intro='完成后会自动显示本机快照。';
    }else if(d.overdue||!d.items.some(item=>!item.manual)){
      tone='warn';title=d.overdue?'自动备份超过预期时间':'未找到定时快照';
      intro='请检查调度服务和快照目录。手动备份不会清除自动备份告警。';
    }else if(d.items.some(item=>item.failedAt!=null)){
      tone='error';title='有快照校验失败';
      intro='请筛选「校验失败」并保留原文件，核对密钥和其他副本。最近一次自动备份成功于 '+when(d.lastSuccess)+'。';
    }else{
      intro='最近一次成功于 '+when(d.lastSuccess)+'。';
    }
    view.dataset.tone=tone;
    text('Title',title);text('Summary',intro);
    const ready=d?.enabled&&d.available;
    el('Metrics').hidden=!ready;
    if(ready){
      const metric=(label,value,note)=>'<div><span>'+esc(label)+'</span><strong>'+esc(value)+'</strong><small>'+esc(note)+'</small></div>';
      el('Metrics').innerHTML=metric('自动计划','每 '+d.intervalSeconds/60+' 分钟','下次预计 '+when(d.nextAt))+
        metric('本机快照',d.count+' 份','合计 '+bytes(d.bytes))+
        metric('磁盘可用空间',bytes(d.freeBytes),'备份需预留临时空间');
    }
    text('Policy',ready?'定时和命令行快照合计保留最近 '+d.keep+' 份。后台手动快照单独保留最新 1 份。'+
      (cooldown(d.backupAllowedAt)?'下次可手动备份时间为 '+when(d.backupAllowedAt)+'。':''):'');
    text('Count',ready?'':'当前无法列出副本。');
    el('Backup').disabled=blocked();
    el('Refresh').disabled=writing||!online();
    const task=d?.active,last=d?.last;
    el('Outcome').dataset.result=task?'busy':last?.ok?'ok':'error';
    text('Outcome',task?operation(task)+'进行中，开始于 '+when(task.startedAt)+'。':
      last&&!last.automatic?operation(last)+(last.ok?'成功':'失败')+' · '+when(last.finishedAt)+
        (last.ok?'':last.action==='verify'?'。请保留原文件，核对密钥并校验其他副本。':'。请核对存储空间和目录权限。'):'');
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
      const response=await request('snapshots');
      if(!current()||seq!==requestSeq)return;
      if(!online()){unavailable();return}
      if(readFailed){text('Error','');readFailed=false}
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
  const manualId=()=>data?.items.find(row=>row.manual)?.id;
  function sameTarget(){
    if(!decision||blocked(decision.id))return false;
    if(!decision.id)return decision.prior===manualId();
    const file=itemFor(decision.id);
    return file.createdAt===decision.createdAt&&file.bytes===decision.bytes;
  }
  function ask(id){
    if(!current()||blocked(id)||dialog.open)return;
    const item=id?itemFor(id):null;
    decision=item?{id,createdAt:item.createdAt,bytes:item.bytes}:{prior:manualId()};
    text('Decision',item?'校验这份快照？':'立即创建加密快照？');
    text('Explain',item?'将校验 '+when(item.createdAt)+' 的副本（'+bytes(item.bytes)+'），在私有临时目录中验证文件认证、数据库完整性与外键。不会替换或切换当前数据库。':
      '完成后会替换上一份后台手动快照。自动计划和定时保留份数保持不变。两次手动备份至少间隔 5 分钟。');
    text('DecisionError','');
    text('Confirm',item?'确认校验':'确认备份');
    confirm.disabled=cancel.disabled=false;
    dialog.showModal();
    cancel.focus();
  }
  async function apply(){
    if(!current()||writing||!dialog.open||!sameTarget()||confirm.disabled)return;
    const id=decision.id;
    writing=true;
    requestSeq++;
    reading=false;
    clearTimeout(timer);
    confirm.disabled=cancel.disabled=true;
    text('Error','');
    present();
    try{
      const result=await request('snapshots/'+(id?'verify':'backup'),id?{id}:{});
      if(current()&&online()&&data)data.active=result;
    }catch(error){
      if(current())text('Error',error.status?error.message:'未收到操作回执，请先刷新核对结果，避免重复提交。');
    }finally{
      writing=false;
      if(current()){
        if(dialog.open)dialog.close();
        if(!online())unavailable();
        else{present();await read(true)}
      }
    }
  }
  filter.onchange=renderRows;
  el('Refresh').onclick=()=>{text('Error','');read(true)};
  el('Backup').onclick=()=>ask();
  el('List').onclick=e=>{
    const button=e.target.closest('[data-mb-verify]');
    if(button)ask(button.dataset.mbVerify);
  };
  confirm.onclick=apply;
  cancel.onclick=()=>dialog.close();
  dialog.oncancel=e=>{if(writing)e.preventDefault()};
  dialog.onclose=()=>{decision=null};
  return {current,refresh:()=>read()};
}
