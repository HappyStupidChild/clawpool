'use strict';

// Only the opaque request number survives a reload. The arguments, filters,
// batch results and decision records stay in the current authenticated view.
let operationsSession=null, operationTarget=null, operationReceipt=null;
// Browser entries get only a random marker. Keep applied filters, never
// results or receipt lookups, in a small per-login map in the current tab.
const operationViews=new Map();
function operationView(hash){
  const saved=operationViews.get(history.state?.operationKey);
  return saved&&saved.hash===hash&&saved.owner===pool?.user?.id&&saved.role===role()&&
    activeToken===sessionStorage.getItem(tokenKey)?saved.view:null;
}
function rememberOperationView(hash,view){
  if(!pool||location.hash!==hash||activeToken!==sessionStorage.getItem(tokenKey))return;
  let key=history.state?.operationKey;
  if(!operationView(hash)){
    key=crypto.getRandomValues(new Uint32Array(4)).join('-');
    history.replaceState({operationKey:key},'',hash);
  }
  operationViews.delete(key);
  operationViews.set(key,{hash,owner:pool.user.id,role:role(),view});
  if(operationViews.size>16)operationViews.delete(operationViews.keys().next().value);
}

const operationKey=owner=>'clawpoolCommand.'+owner;
const operationNumber=owner=>sessionStorage.getItem(operationKey(owner));
const operationStates=['review','pending','queued','running','done','failed','rejected','cancelled'];
const operationActions={approve:'批准',reject:'拒绝',cancelCommand:'取消',resolve:'完成核查'};
const operationCaptions={
  approve:'批准后将排空节点并执行操作。请确认设备、操作和所有参数。',
  reject:'确定拒绝此申请？该操作将不再执行。',
  cancelCommand:'确定取消此操作？请先核对目标设备。',
  resolve:'确认已在目标设备核查结果？此记录将标为失败，不会重放。请另行恢复接单。'
};
const operationButton=(id,label,style='')=>`<button type="button" id="op${id}" class="${style}">${label}</button>`;
const operationPath=id=>'commands/'+encodeURIComponent(id);
function operationState(c){
  let caption=commandStates[c.status];
  if(c.kind==='worker.update'&&c.status==='failed'&&upgradeOutcome(c))caption='原回执失败';
  if(c.kind==='upgrade'&&c.status==='failed'&&upgradeOutcome(c))caption='原回执失败';
  if(c.kind==='upgrade'&&c.status==='done'&&c.message?.startsWith('后续核验通过'))caption='核验成功';
  return `<span class="pill ${esc(c.status)}">${esc(caption)}</span>`;
}
const operationBatch=c=>c.batchId?`<button type="button" class="simple" data-op="batch" data-batch="${esc(c.batchId)}">同批次</button>`:'';
const operationDeadline=c=>c.deadlineAt?`<span class="opDue" data-due="${c.deadlineAt}" title="${date(c.deadlineAt)}">${icon('clock')}<span></span></span>`:'';

function resetOperations(logout=false){
  operationsSession?.dispose();
  operationsSession=null;
  if(logout || location.hash!=='#commands')operationTarget=null;
  if(logout){operationReceipt=null;operationViews.clear();}
}

// Pass the batch only to the next authenticated view. No search term,
// actor or operation ID is written to the URL or browser storage.
function openOperationBatch(id,member){
  if(!validRef(id)||!pool||!canOperate()||document.hidden||!$('#warning').hidden||
    activeToken!==sessionStorage.getItem(tokenKey))return;
  if(member&&(!portalId.test(member.id)||!portalId.test(member.node)))return;
  operationTarget={owner:pool.user.id,id,member:member&&{id:member.id,node:member.node,batchId:id}};
  location.hash='commands';
}

function operationUnconfirmed(){
  if(!pool||!canOperate())return true;
  if(!operationNumber(pool.user.id))return false;
  if(operationsSession)operationsSession.receipt(true);
  else location.hash='commands';
  toast('请先核对上一次运维请求的回执');
  return true;
}

const operationOnline=()=>!document.hidden&&$('#warning').hidden&&navigator.onLine!==false;
function checkedOperationReceipt(result,owner,requestId,submission){
  // A direct submission has the original targets. A recovery must identify
  // both the request and its ordered members before we release the retry lock.
  const {batchId,ids,status}=result||{}, nodes=submission?.nodes??result?.nodes;
  const unique=(values,valid)=>Array.isArray(values)&&values.length>0&&values.length<=50&&
    values.every(valid)&&new Set(values).size===values.length;
  if(!validRef(batchId)||!unique(ids,validRef)||!unique(nodes,id=>typeof id==='string'&&portalId.test(id))||
    nodes.length!==ids.length||!['pending','queued'].includes(status))throw Error('未收到完整回执');
  if((!submission||result.requestId!==undefined)&&result.requestId!==requestId)throw Error('回执请求号不匹配');
  if(submission){
    const expected=isAdmin()||submission.kind==='probe'?'queued':'pending';
    if(status!==expected)throw Error('回执状态不匹配');
    if(result.nodes!==undefined&&(!Array.isArray(result.nodes)||result.nodes.length!==nodes.length||
      result.nodes.some((id,i)=>id!==nodes[i])))throw Error('回执设备不匹配');
  }
  return {owner,requestId,batchId,ids,nodes,status};
}

async function submitOperation(body,configuration){
  if(operationUnconfirmed())return;
  if(!operationOnline())throw Error('连接中断，请恢复网络后重新提交。');
  const owner=pool.user.id, token=activeToken, handler=editHandler, hash=location.hash, access=role();
  const key=operationKey(owner), requestId=crypto.randomUUID();
  const current=()=>pool?.user.id===owner&&activeToken===token&&sessionStorage.getItem(tokenKey)===token&&
    role()===access&&editHandler===handler&&location.hash===hash&&operationNumber(owner)===requestId;
  sessionStorage.setItem(key,requestId);
  operationReceipt=null;
  // The editor can also be opened outside the operations page. Invalidate a
  // late response even if the connection or original view has since returned.
  const events=new AbortController(), interrupt=()=>events.abort();
  for(const event of ['offline','pagehide','hashchange','visibilitychange'])
    window.addEventListener(event,interrupt,{signal:events.signal,capture:true});
  try{
    // Configuration confirmations use the same receipt recovery without placing
    // provider settings or sealed credentials in ordinary operation arguments.
    const result=configuration?await request('device-config/apply',{...configuration,requestId},requestId):
      await request('commands',{...body,requestId},requestId);
    if(!current())return;
    if(events.signal.aborted||!operationOnline())return void operationUnconfirmed();
    operationReceipt=checkedOperationReceipt(result,owner,requestId,body);
    sessionStorage.removeItem(key);
    operationsSession?.receipt();
    return result;
  }catch(error){
    if(!current())return;
    if(!events.signal.aborted&&operationOnline()&&[400,403,404,409,413,422,429].includes(error.status)){
      sessionStorage.removeItem(key);
      operationsSession?.receipt();
      throw error;
    }
    operationUnconfirmed();
  }finally{
    events.abort();
  }
}

function operationControls(c){
  const actions=[];
  if(isAdmin()&&c.status==='pending'){
    if(c.actor!==pool.user.id)actions.push('approve');
    actions.push('reject');
  }
  if(isAdmin()&&c.status==='review')actions.push('resolve');
  if((c.status==='queued'&&isAdmin())||(['pending','queued'].includes(c.status)&&c.actor===pool.user.id))
    actions.push('cancelCommand');
  return actions;
}

function upgradeOutcome(c){
  if(c.kind==='worker.update'){
    const n=findNode(c.node);
    if(!n?.online||!['review','failed'].includes(c.status)||n.workerVersion!==c.args?.version)return '';
    return n.machine?.workerUpdate?.verifiedOperation===c.id?'新实例、版本和安装包已核验。原记录保留人工处理结果。':
      '已运行目标版本 '+n.workerVersion+'，尚不能确认本次安装回执。';
  }
  if(c.kind!=='upgrade')return '';
  if(c.status==='done'&&c.message?.startsWith('后续核验通过'))return '已核验成功';
  if(c.status==='running')return '正在升级或核验，请勿重复提交';
  if(!['failed','review'].includes(c.status))return '';
  const n=findNode(c.node),m=n?.machine,r=m?.upgradeCheck;
  if(!n?.online||!m?.gateway||!r||!r.healthy||r.pending||r.split||
    m.version!==c.args?.version||r.cliVersion!==m.version||r.gatewayVersion!==m.version)return '';
  if(c.status==='review')return '已核验目标版本 '+m.version+' 生效，本次操作仍待核查';
  return '已核验目标版本 '+m.version+' 生效 · '+(/WORKER_UPGRADES|授权/.test(c.message)?'当时未获本机授权':'无法确认由本次操作完成');
}
function upgradePanel(c){
  if(c.kind!=='upgrade')return '';
  const proof=c.upgradeEvidence,n=findNode(c.node);
  return `<section class="opUpgrade"><h3>运行版本核验</h3>
    ${proof?`<p>已核验成功 · ${esc(proof.before)} → ${esc(proof.after)}</p>
      <dl><div><dt>本机开始</dt><dd>${date(proof.createdAtMs)}</dd></div>
      <div><dt>实际完成</dt><dd>${date(proof.finishedAtMs)}</dd></div>
      <div><dt>原回执</dt><dd>${esc(commandStates[proof.originalStatus])} · ${date(proof.originalAt)}<br>${esc(proof.originalMessage)}</dd></div></dl>`:
      `<p>${esc(upgradeOutcome(c)||'执行记录和设备当前状态分别核对。')}</p>`}
    ${n?`<p>最近上报的 CLI · ${esc(n.machine?.version||'未知')}</p>${releaseSummary(n)}
    ${n.online&&n.machine&&!commandBusy(n,'probe')?`<button type="button" id="opProbe" data-node="${esc(n.id)}">重新核验版本</button>`:''}`:''}
    ${n?.paused?'<p>接单仍暂停。请先检查业务状态，再手动恢复。</p>':''}
  </section>`;
}

function operationRow(c){
  const n=findNode(c.node);
  const buttons=operationControls(c).map(verb=>button(verb,c.id,operationActions[verb],'opDecide')).join('');
  const message=upgradeOutcome(c)||c.message||({review:'请核实本机状态',pending:'等待管理员审批',queued:'等待设备领取',running:'等待设备回传'}[c.status]||commandStates[c.status]);
  return `<article class="opRow" data-id="${esc(c.id)}" data-status="${esc(c.status)}">
    <div class="opSubject"><strong>${esc(operationName(c.kind))}</strong>
      ${n?`<a href="#nodes/${encodeURIComponent(c.node)}/commands">${icon('server')}${esc(c.node)}</a>`:`<small>${esc(c.node)}</small>`}
    </div>
    <div class="opState">${operationState(c)}${operationDeadline(c)}</div>
    <div class="opBrief"><span>${esc(message)}</span><small>操作号 · ${esc(c.id)}</small></div>
    <div class="opOwner"><span>${esc(c.actor)}</span><small>${date(c.createdAt)}</small></div>
    <div class="opActions"><div>${action('inspect',c.id,'详情')}${operationBatch(c)}</div>${buttons}</div>
  </article>`;
}

function operationDetail(c){
  const args=Object.entries(c.args||{}).map(([k,v])=>`<div><dt>${esc(k)}</dt><dd>${esc(JSON.stringify(v))}</dd></div>`).join('');
  const note=(c.kind==='worker.update'&&({
    queued:'同批次首台核验通过后继续分批升级。轮到本机时先排空任务和待回传结果。',
    running:'等待 Worker 重启并上报新版本。若设备掉线，请保留现场并核对登录服务。',
    review:'未能确认重启结果。请核对实际运行版本及升级日志，完成核查后再恢复接单。'
  })[c.status])||{
    pending:c.actor===pool.user.id?'本人发起的申请需由其他管理员批准。':'请在审批前确认设备和操作参数。',
    queued:'等待节点领取。设备完成在途任务后执行。',
    running:'等待设备上报结果。逾期未确认时，请先到设备核查。',
    review:'执行结果不明。请先核实设备实际状态，完成核查会将记录标为失败。'
  }[c.status];
  const names={approve:'批准申请',reject:'拒绝申请',cancel:'取消操作',resolve:'完成核查'};
  const decisions=c.decisions.map(d=>`<div class="opDecision">${icon('check')}<strong>${esc(names[d.verb])}</strong><span>${esc(d.actor)}</span><small>${date(d.at)}</small></div>`).join('');
  return `<div id="opDetail" data-id="${esc(c.id)}" data-status="${esc(c.status)}">
    <div class="opHero">
      <div class="opTitle"><h2>${esc(operationName(c.kind))}</h2>${operationState(c)}</div>
      <div class="opTarget">${icon('server')}<strong>${esc(c.node)}</strong>${operationDeadline(c)}</div>
      ${note?`<p>${esc(note)}</p>`:''}
    </div>
    <section><h3>操作信息</h3>
      <dl>
        <div><dt>发起人</dt><dd>${esc(c.actor)}</dd></div>
        <div><dt>提交时间</dt><dd>${date(c.createdAt)}</dd></div>
        <div><dt>最近更新</dt><dd>${date(c.updatedAt)}</dd></div>
        ${c.deadlineAt?`<div><dt>${c.status==='running'?'回传':'当前'}期限</dt><dd>${date(c.deadlineAt)}</dd></div>`:''}
        <div><dt>操作号</dt><dd>${esc(c.id)}</dd></div>
        <div><dt>批次号</dt><dd>${esc(c.batchId||'未记录')} ${operationBatch(c)}</dd></div>
      </dl>
    </section>
    <section><h3>操作参数</h3>${args?`<dl>${args}</dl>`:'<small>无附加参数</small>'}</section>
    ${upgradePanel(c)}
    ${c.kind==='config.apply'&&isAdmin()&&!pool.demo?`<section><h3>配置核对</h3>
      <a href="#management/configuration/${esc(c.node)}">查看该设备最近上报的配置 ${icon('next')}</a>
      <p>配置记录仅列出变更范围。请核对设备回执与最近上报时间。</p></section>`:''}
    ${c.kind==='worker.update'&&isAdmin()&&!pool.demo?`<section><h3>Worker 版本</h3>
      <p>升级目标 · ${esc(c.args.version)}　最近心跳 · ${esc(findNode(c.node)?.workerVersion||'未上报')}</p>
      ${upgradeOutcome(c)?'<p>'+esc(upgradeOutcome(c))+'</p>':''}
      ${c.args.applyDelegated?'<p>已选择最高管理权限。升级核验后按执行端现有委托自动应用，缺少委托且权限不足时需在本机确认。请在「版本与升级」核对执行结果。</p>':c.args.requestFullAccess?'<p>已随包申请最高管理权限。安装核验通过后由机主在执行机控制台决定，申请有效期 24 小时。</p>':''}
      ${findNode(c.node)?.paused?'<p>设备暂停接单。核对结果后，请在设备详情恢复接单。</p>':''}
      <button type="button" class="simple" id="opWorkerUpdates" data-node="${esc(c.node)}">查看 Worker 版本与升级</button></section>`:''}
    <section><h3>执行消息</h3><p>${esc(c.message||'暂无执行消息')}</p></section>
    <section><h3>人工处理记录</h3>${decisions||'<small>暂无可查记录，早期操作可能未记录处理人。</small>'}</section>
    <div class="opFoot">${operationButton('Reload',icon('refresh')+'刷新')}
      ${operationControls(c).map(v=>button(v,c.id,operationActions[v],'opDecide')).join('')}
    </div>
  </div>`;
}

function operationsLayout(node){
  const kinds={...operationLabels};
  for(const [k,v] of Object.entries(powerNames))if(k.startsWith('power.'))kinds[k]=v;
  return `<div class="opIntro"><small>待核查和临近到期的申请优先显示。结果不明时请先核查本机状态。</small>
    <div><a id="opBatches" href="#operationBatches${node?'/'+encodeURIComponent(node):''}">${icon('controls')}运维批次</a>${node?'':approvalNoticesEntry()}${operationButton('Lookup','查回执','simple')}${operationButton('Refresh',icon('refresh')+'刷新')}</div>
  </div>
  <div id="opReceipt" hidden></div>
  <form id="opFind" class="panel" hidden autocomplete="off">
    <label>本人发起的运维请求号<input id="opRequest" maxlength="64" required spellcheck="false" autocapitalize="none" autocorrect="off" enterkeyhint="search" placeholder="输入完整请求号"></label>
    <button id="opLookupCheck" class="primary">查询回执</button><small id="opLookupNote" role="status"></small>
  </form>
  <form class="panel" id="opSearchForm" autocomplete="off">
    <div class="opFind">
      <label class="opText">${icon('searchIcon')}<input id="opQ" type="search" maxlength="120" placeholder="操作、设备、发起人、编号或消息" aria-label="搜索运维记录"></label>
      ${operationButton('Toggle',icon('controls')+'筛选','simple')}
      <button id="opSearch" class="primary">查询</button>${operationButton('Reset','重置','simple')}
    </div>
    <div id="opFilters">
      <label>操作状态<select id="opStatus">${option('','全部状态')}${options(commandStates)}</select></label>
      <label>操作类型<select id="opKind">${option('','全部操作')}${options(kinds)}</select></label>
      <label>设备 ID<input id="opNode" value="${esc(node)}" placeholder="完整 ID" maxlength="64" list="opDevices" spellcheck="false" ${node?'disabled':''}></label>
      <datalist id="opDevices">${selectItems(pool.nodes.slice(0,256).map(n=>n.id))}</datalist>
      <label>批次号<input id="opBatch" placeholder="完整批次号" maxlength="64" spellcheck="false"></label>
      <label class="tick"><input id="opMine" type="checkbox">我发起的</label>
    </div>
    <small id="opCriteria" hidden></small>
  </form>
  <div id="opResults" aria-live="polite"></div>`;
}

function operationList(data,criteria){
  const {counts,page,pageSize,total,items}=data;
  const pages=Math.max(1,Math.ceil(total/pageSize));
  return `<section id="opSummary" class="panel" aria-label="各状态数量，点击筛选或取消筛选">
    ${operationStates.map(state=>`<button type="button" data-state="${state}" aria-pressed="${criteria.status===state}">
      <span>${esc(commandStates[state])}</span><strong>${counts[state]||0}</strong></button>`).join('')}
  </section>
  <div class="opCaption"><h2>${criteria.node?'设备运维记录':'运维记录'} <span>${total}</span></h2>
    <small>${criteria.status?esc(commandStates[criteria.status])+' · ':''}更新于 ${clock(data.now)}</small>
  </div>
  ${items.length?`<div class="commands panel">
    <div class="opHeader"><span>操作 / 设备</span><span>状态 / 剩余时间</span><span>消息 / 操作号</span><span>发起人 / 提交时间</span><span>处理</span></div>
    ${items.map(operationRow).join('')}</div>`:empty(page>1?'本页已无记录，请返回首页。':pool.demo&&!Object.values(criteria).some(Boolean)?'体验批量操作 · 发起运维 → 勾选多台 Mac → 刷新设备信息':'没有匹配的运维记录')}
  <div class="opPaging">
    <small>第 ${page} / ${pages} 页 · 每页 ${pageSize} 条</small>
    <div><button id="opFirst" ${page<=1?'disabled':''}>首页</button><button id="opPrev" ${page<=1?'disabled':''}>上一页</button>
    <button id="opNext" ${page>=pages?'disabled':''}>下一页</button></div>
  </div>`;
}

function renderOperations(node=''){
  const host=$(node?'#opSlot':'#content');
  if(!host||!canOperate())return resetOperations();
  if(operationsSession)return operationsSession.sync(host);
  if(!node)views.delete(host);
  const root=document.createElement('section');
  root.id='opPage';
  root.innerHTML=operationsLayout(node);
  host.replaceChildren(root);
  const field=name=>root.querySelector('#op'+name);
  const owner=pool.user.id, access=role(), hash=location.hash,token=activeToken;
  const session=operationsSession={dispose,sync,refresh:reload,offline,act,receipt};
  const live=()=>operationsSession===session&&location.hash===hash&&pool?.user.id===owner&&role()===access&&root.isConnected&&
    token===activeToken&&token===sessionStorage.getItem(tokenKey);
  const signature=()=>JSON.stringify([pool.commandCounts,pool.commands.map(c=>[c.id,c.status,c.updatedAt])]);
  const criteria=()=>({q:field('Q').value.trim(),node:node||field('Node').value.trim(),
    batchId:field('Batch').value.trim(),kind:field('Kind').value,status:field('Status').value,mine:field('Mine').checked});
  let listSeq=0, detailSeq=0, lookupSeq=0, currentPage=1;
  let signatureAtLoad='', dirty=false, loading=false, stale=false, resumeList=false, deciding=false;
  let dialog=null, inspected='', detailClock, listClock, activeBatch='',memberTarget=null;
  const signal=new AbortController(), listener={signal:signal.signal};
  const ticker=setInterval(tick,1000);
  window.addEventListener('offline',offline,listener);
  document.addEventListener('visibilitychange',visibility,listener);
  window.addEventListener('pagehide',hide,listener);
  window.addEventListener('pageshow',event=>{if(event.persisted)visibility();},listener);

  function dispose(){
    signal.abort();
    clearInterval(ticker);
    close();
    if(!node)$('#contextAction').disabled=false;
    root.remove();
  }
  function sync(mount){
    if(!root.isConnected)mount.replaceChildren(root);
    if(!live()||document.hidden)return;
    tick();
    // A foreground refresh also calls reload() after render. Give that
    // explicit read priority over a second request from the poll.
    queueMicrotask(()=>{
      if(!live()||!operationOnline()||deciding)return;
      const changed=signatureAtLoad!==signature();
      // Refresh the read-only detail only when its operation has moved on.
      // A decision, receipt lookup or error requiring review is never retried.
      if(inspected&&dialog?.querySelector('#opDetail')&&!pressingNavigation(dialog)){
        const row=pool.commands.find(c=>c.id===inspected);
        if(row ? row.updatedAt>detailClock.updatedAt||
          (row.updatedAt===detailClock.updatedAt&&row.status!==detailClock.status)
          : changed&&['pending','queued','running','review'].includes(detailClock.status)){
          void inspect(inspected,false,true);
        }
      }
      if(!dirty&&!loading&&(resumeList||(!stale&&changed)))void load(currentPage,true);
    });
  }
  function hide(){
    listSeq++; loading=false;
    memberTarget=null;
    clearLookup();
    field('Find').reset();
    field('Find').hidden=true;
    if(dialog)errorDetail('页面已切到后台，请重新读取运维详情。');
  }
  function visibility(){
    if(document.hidden)return hide();
    if(!live())return;
    receipt();
    if(inspected&&!deciding)void inspect(inspected);
    void reload();
  }
  function offline(){
    if(!live())return;
    clearLookup('连接中断，请恢复后重新查询回执。');
    if(!dirty){
      // An aborted state poll may recover without an OS online event.
      // Preserve errors from invalid searches and never submit edited fields.
      if(!stale)resumeList=true;
      if(resumeList)listError('连接中断，恢复后将重新读取运维记录。');
    }
    if(dialog)errorDetail('连接中断。请恢复网络后读取详情，核对处理结果。');
  }
  function invalid(text){
    return invalidHistoryInput(text)||/cp_[a-z0-9_-]{43}/i.test(text);
  }
  function listError(message){
    listSeq++; stale=true; loading=false;
    memberTarget=null;
    field('Results').innerHTML=`<div id="opListError" class="panel opNotice" role="alert">${esc(message)}
      ${operationButton('ListRetry','重新查询')}</div>`;
  }
  function reload(){
    if(!dirty&&!document.hidden)return load(currentPage,true);
  }
  function describe(filter){
    const lines=[commandStates[filter.status],filter.kind&&operationName(filter.kind),
      !node&&filter.node&&'设备 '+filter.node,filter.batchId&&'批次 '+filter.batchId,filter.mine&&'我发起的'].filter(Boolean);
    const note=field('Criteria');
    note.textContent=lines.join(' · ');
    note.hidden=!lines.length;
  }
  async function load(target,quiet=false){
    if(!live())return;
    resumeList=false;
    const filter=criteria();
    if([filter.q,filter.node,filter.batchId].some(invalid)||filter.node&&!portalId.test(filter.node)||filter.batchId&&!validRef(filter.batchId))
      return listError('请核对完整设备 ID、批次号及搜索内容，请勿输入令牌。');
    const seq=++listSeq, started=performance.now();
    const results=field('Results');
    currentPage=target;
    signatureAtLoad=signature();
    loading=true; dirty=stale=false;
    describe(filter);
    if(!quiet||!results.querySelector('#opSummary'))results.innerHTML=empty('正在查询运维记录…');
    try{
      const data=await request('commands/history',{page:target,...filter});
      if(!live()||seq!==listSeq)return;
      // A request started before the pointer went down can also replace its
      // target. Keep the read-only control for this click and retry on poll.
      if(quiet&&pressingNavigation(results)){
        signatureAtLoad='';
        loading=false;
        return;
      }
      listClock={started,now:data.now};
      results.innerHTML=operationList(data,filter);
      if(!quiet||!operationView(hash))rememberOperationView(hash,{filter,page:target});
      loading=false;
      tick();
      // A batch may span two result pages. Filter to its unique device, then
      // check the returned operation before opening the existing detail view.
      if(memberTarget){
        const expected=memberTarget;
        memberTarget=null;
        if(filter.node===expected.node&&filter.batchId===expected.batchId&&!document.hidden){
          const match=data.items.find(c=>c.id===expected.id&&c.node===expected.node&&c.batchId===expected.batchId);
          if(match)void inspect(match.id);
          else toast('批次与设备记录不匹配，请刷新后核对操作号。');
        }
      }
    }catch(error){
      if(live()&&seq===listSeq)listError(error.status?error.message:'未能读取运维记录，请稍后重试。');
    }
  }
  function editCriteria(){
    listSeq++; loading=false; dirty=true; resumeList=false;
    memberTarget=null;
    field('Criteria').hidden=true;
    field('Results').innerHTML=empty('筛选条件已修改，点击查询更新结果。');
  }
  function byBatch(id){
    if(!validRef(id))return;
    close();
    if(node){
      return openOperationBatch(id);
    }
    field('SearchForm').reset();
    field('Batch').value=id;
    void load(1);
    field('SearchForm').scrollIntoView({block:'nearest'});
  }
  function toggleFilters(open){
    field('Filters').classList.toggle('expanded',open);
    field('Toggle').setAttribute('aria-expanded',open);
  }
  field('Toggle').setAttribute('aria-controls','opFilters');
  toggleFilters(false);
  field('SearchForm').oninput=editCriteria;
  field('SearchForm').onchange=e=>{if(e.target.matches('select,input[type=checkbox]'))editCriteria();};
  field('SearchForm').onsubmit=event=>{event.preventDefault();void load(1);};
  root.addEventListener('click',event=>{
    const b=event.target.closest('button');
    if(!b||!live())return;
    if(b.dataset.op==='batch')return byBatch(b.dataset.batch);
    if(b.dataset.state){
      const input=field('Status');
      input.value=input.value===b.dataset.state?'':b.dataset.state;
      return void load(1);
    }
    switch(b.id){
      case 'opToggle':return toggleFilters(!field('Filters').classList.contains('expanded'));
      case 'opListRetry':case 'opRefresh':return void load(dirty?1:currentPage);
      case 'opReset':field('SearchForm').reset();return void load(1);
      case 'opFirst':case 'opNext':case 'opPrev':
        void load(b.id==='opFirst'?1:currentPage+(b.id==='opNext'?1:-1));
        return field('Results').scrollIntoView({block:'start'});
      case 'opLookup':
        field('Find').hidden=!field('Find').hidden;
        clearLookup();
        if(!field('Find').hidden)field('Request').focus();
        else field('Find').reset();
        return;
      case 'opCheck':return void lookup(operationNumber(owner),false);
      case 'opInspect':
        if(!operationOnline())return toast('请恢复网络后再查看批次。');
        return byBatch(activeBatch);
      case 'opClear':{
        const id=operationNumber(owner), seq=lookupSeq;
        if(!operationOnline())return toast('请恢复网络后再核对回执。');
        if(!id||!confirm('放弃本次回执核对？操作可能已经提交，放弃不会撤销。请先记录请求号，避免重复发起。'))return;
        if(!live()||seq!==lookupSeq||!operationOnline()||activeToken!==sessionStorage.getItem(tokenKey)||operationNumber(owner)!==id)return;
        sessionStorage.removeItem(operationKey(owner));
        return receipt();
      }
    }
  });

  function clearLookup(message=''){
    lookupSeq++;
    field('LookupCheck').disabled=false;
    field('LookupNote').textContent=message;
    if(field('Check')){
      field('Check').disabled=false;
      field('ReceiptNote').textContent=message;
    }
  }
  field('Request').oninput=()=>clearLookup();
  function receipt(scroll=false,queried=false){
    clearLookup();
    const id=operationNumber(owner), bar=field('Receipt');
    const match=operationReceipt?.owner===owner?operationReceipt:null;
    const outside=!!(node&&match&&!match.nodes.includes(node));
    const found=outside&&!queried?null:match;
    activeBatch=found?.batchId||'';
    if(!node)$('#contextAction').disabled=!!id;
    bar.hidden=!id&&!found;
    bar.classList.toggle('pendingReceipt',!!id);
    bar.classList.toggle('otherReceipt',!!found&&outside);
    bar.innerHTML=id?`<div><strong>运维请求待核实</strong><p>未收到完整回执。请先查询，避免重复操作。</p>
      <small>请求号 · ${esc(id)}</small><p id="opReceiptNote" role="status"></p></div>
      <div>${operationButton('Check','查询回执','primary')}${operationButton('Clear','放弃核对','simple')}</div>`:found?
      `<div><strong>${outside?'此批次不包含当前设备 '+esc(node):'已受理 '+found.ids.length+' 台设备 · 提交时'+esc(commandStates[found.status])}</strong>
        ${outside?`<p>该请求涉及其他 ${found.ids.length} 台设备，可查看批次核对目标。</p>`:''}
        <p>请求号 · ${esc(found.requestId)}</p><small>批次号 · ${esc(found.batchId)}</small></div>
        ${operationButton('Inspect','查看本批次'+icon('next'))}`:'';
    if(scroll)bar.scrollIntoView({block:'nearest'});
  }
  field('Find').onsubmit=event=>{
    event.preventDefault();
    void lookup(field('Request').value.trim(),true);
  };
  async function lookup(requestId,manual){
    const note=field(manual?'LookupNote':'ReceiptNote'), pending=operationNumber(owner);
    if(!operationOnline()){
      note.textContent='请恢复网络后再查询回执。';
      return;
    }
    if(typeof requestId!=='string'||!portalId.test(requestId)||invalid(requestId)){
      note.textContent='请填写有效的运维请求号，请勿输入令牌。';
      return;
    }
    if(pending&&pending!==requestId){
      note.textContent='请先核对上方未确认的请求，再查询其他回执。';
      return;
    }
    const seq=++lookupSeq, token=activeToken, hash=location.hash;
    const current=()=>live()&&seq===lookupSeq&&operationOnline()&&location.hash===hash&&activeToken===token&&
      sessionStorage.getItem(tokenKey)===token&&operationNumber(owner)===pending&&
      (!manual||(!field('Find').hidden&&field('Request').value.trim()===requestId));
    if(!pending)field('Receipt').hidden=true;
    field('LookupCheck').disabled=true;
    if(field('Check'))field('Check').disabled=true;
    note.textContent='正在读取回执…';
    try{
      const result=await request('commands/receipt',{requestId,includeNodes:true});
      if(!current())return;
      operationReceipt=checkedOperationReceipt(result,owner,requestId);
      if(pending===requestId)sessionStorage.removeItem(operationKey(owner));
      field('Find').hidden=true;
      field('Find').reset();
      receipt(true,true);
    }catch(error){
      if(current())note.textContent=error.status===404?'暂未查到回执，原请求仍可能到达，请稍后重新查询。':'未能读取完整回执，请稍后重新查询。';
    }finally{
      if(live()&&seq===lookupSeq){
        field('LookupCheck').disabled=false;
        if(field('Check'))field('Check').disabled=false;
      }
    }
  }

  // A server timestamp plus monotonic elapsed time protects a decision even if
  // the Mac or phone has a different clock. The server checks again on write.
  const elapsed=stamp=>Math.max(pool.now,stamp.now+Math.max(0,performance.now()-stamp.started));
  function tick(){
    if(!live()||document.hidden)return;
    for(const [scope,stamp] of [[root,listClock],[dialog,detailClock]]){
      if(!scope||!stamp)continue;
      const now=elapsed(stamp);
      for(const label of scope.querySelectorAll('[data-due]')){
        const seconds=Math.ceil((Number(label.dataset.due)-now)/1000);
        const text=seconds<=0?'已到期，请刷新':seconds>=60?Math.floor(seconds/60)+' 分 '+seconds%60+' 秒':seconds+' 秒';
        if(label.lastElementChild.textContent!==text)label.lastElementChild.textContent=text;
        label.classList.toggle('urgent',seconds<=120);
        if(seconds<=0)for(const b of label.closest('.opRow,#opDetail').querySelectorAll('.opDecide'))b.disabled=true;
      }
    }
  }
  function close(){
    detailSeq++;
    inspected='';
    detailClock=null;
    if(dialog){
      dialog.close();
      dialog.remove();
      dialog=null;
    }
  }
  function modal(id){
    inspected=id;
    if(!dialog){
      const element=dialog=document.createElement('dialog');
      dialog.id='opDialog';
      dialog.setAttribute('aria-labelledby','opTitle');
      dialog.innerHTML=`<div class="opBar"><h2 id="opTitle">${icon('controls')}运维详情</h2>
        ${operationButton('Close','关闭','simple')}</div><div id="opBody"></div>`;
      dialog.onclick=event=>{
        const b=event.target.closest('button');
        if(!b||!live())return;
        if(b.id==='opClose')close();
        else if(b.id==='opWorkerUpdates'){close();openWorkerUpdates([b.dataset.node]);}
        else if(b.id==='opProbe'&&operationOnline()&&!deciding){
          const n=findNode(b.dataset.node);
          if(n?.online&&!commandBusy(n,'probe')){close();commandEditor([n.id],'probe');}
        }
        else if(b.dataset.op==='batch')byBatch(b.dataset.batch);
        else if(['opReload','opRetry'].includes(b.id)&&!deciding)void inspect(inspected,true);
      };
      dialog.onclose=()=>{if(dialog===element)close();};
      document.body.append(dialog);
      dialog.showModal();
    }
    return dialog.querySelector('#opBody');
  }
  function errorDetail(message,id=inspected){
    detailSeq++;
    if(!live()||!id)return;
    modal(id).innerHTML=`<div id="opError" role="alert">
      <strong>请重新核对操作</strong><p>${esc(message)}</p>
      <small>操作号 · ${esc(id)}</small>
      ${operationButton('Retry','查询最新状态')}</div>`;
  }
  async function inspect(id,updateState=false,follow=false){
    if(!live()||!id)return;
    const seq=++detailSeq, started=performance.now();
    const body=modal(id);
    const top=follow?dialog.scrollTop:0;
    body.innerHTML=empty('正在读取运维详情…');
    try{
      const c=await request(operationPath(id));
      if(!live()||detailSeq!==seq)return;
      if(c.id!==id||document.hidden)return errorDetail('请重新读取最新状态。');
      detailClock={started,now:c.now,status:c.status,updatedAt:c.updatedAt};
      body.innerHTML=operationDetail(c);
      dialog.scrollTop=top;
      tick();
      if(updateState)void refresh(false);
    }catch(error){
      if(live()&&seq===detailSeq)errorDetail(error.status?error.message:'未能读取运维详情，请检查网络。');
    }
  }
  async function act(control){
    if(!live()||deciding||document.hidden)return;
    const {id,action:verb}=control.dataset;
    if(verb==='inspect')return inspect(id);
    const source=control.closest('.opRow,#opDetail');
    if(!source||source.dataset.id!==id||!Object.hasOwn(operationActions,verb))return;
    const inDialog=source.id==='opDetail';
    const seq=++detailSeq, started=performance.now();
    let posted=false;
    deciding=true;
    control.disabled=true;
    try{
      const c=await request(operationPath(id));
      if(!live()||seq!==detailSeq||document.hidden||!source.isConnected)return;
      const changed=()=>c.deadlineAt&&c.deadlineAt<=elapsed({started,now:c.now});
      if(c.id!==id||c.status!==source.dataset.status||!operationControls(c).includes(verb)||changed())
        return errorDetail('状态已变化或当前期限已过，没有提交处理决定。',id);
      const lines=[operationCaptions[verb],c.node+' · '+operationName(c.kind),'发起人 · '+c.actor,
        '操作号 · '+c.id,c.deadlineAt?'期限 · '+date(c.deadlineAt):'',JSON.stringify(c.args)];
      if(c.kind==='worker.update'&&verb==='cancelCommand')
        lines.push('此操作也会取消同批次尚未下发的 Worker 升级，已下发的升级将继续执行。');
      if(!confirm(lines.filter(Boolean).join('\n')))return;
      if(!live()||seq!==detailSeq||document.hidden)return;
      if(changed())return errorDetail('确认时期限已过，未提交处理决定。',id);
      posted=true;
      await request(operationPath(id)+'/'+(verb==='cancelCommand'?'cancel':verb),{expectedStatus:c.status});
      if(!live())return;
      toast('运维记录已更新');
      if(inDialog&&detailSeq===seq)void inspect(id);
      await refresh();
    }catch(error){
      if(!live()||seq!==detailSeq)return;
      const message=error.status===409?'状态已变化或操作已到期。请读取最新记录。':
        error.status&&error.status<500?error.message:posted?'未收到确认，请查询最新状态和人工处理记录，避免重复操作。':'未能读取最新状态，未提交处理决定。';
      errorDetail(message,id);
    }finally{
      deciding=false;
      control.disabled=false;
      tick();
    }
  }

  receipt();
  const saved=operationView(hash);
  if(!node&&operationTarget?.owner===owner){
    field('Batch').value=operationTarget.id;
    memberTarget=operationTarget.member;
    if(memberTarget)field('Node').value=memberTarget.node;
  }
  else if(saved?.filter){
    const {filter}=saved;
    field('Q').value=filter.q;
    field('Kind').value=filter.kind;
    field('Status').value=filter.status;
    field('Batch').value=filter.batchId;
    field('Mine').checked=filter.mine;
    if(!node)field('Node').value=filter.node;
    currentPage=saved.page;
  }else if(!node)field('Status').value=$('#status').value;
  operationTarget=null;
  void load(currentPage);
}
