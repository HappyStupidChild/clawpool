'use strict';

// Only the current, visible editor may receive asynchronous results. Keep the
// lookup key in memory across a backgrounded write, never the prompt or consent.
let approvalSession=null;
function resetApprovals(){
  const old=approvalSession;
  approvalSession=null;
  old?.dispose();
}
function initializeApprovals(){
  document.addEventListener('visibilitychange',()=>approvalSession?.visibility(document.hidden));
  window.addEventListener('pagehide',()=>approvalSession?.visibility(true));
  window.addEventListener('pageshow',e=>{if(e.persisted)approvalSession?.visibility(false);});
  window.addEventListener('storage',e=>{if(e.key===tokenKey||e.key===null)resetApprovals();});
  editor.addEventListener('close',()=>{if(!editor.open)resetApprovals();});
}
function reviewApplicationJob(id){
  const job=selected?.pendingApp?.id===id&&$('#detail').open?selected.pendingApp:pendingAppJob(id);
  if(!job)return toast('待审任务已变更，请刷新后核对');
  openApprovals(job.appId,{id,appId:job.appId,capability:job.capability,requestId:job.appRequestId||job.requestId});
}

function openApprovals(appId='',direct=null,record=false){
  if(!pool||!isAdmin()||document.hidden)return;
  resetApprovals();
  selected=null;
  $('#detail').close();
  views.delete($('#detailBody'));
  $('#detailBody').replaceChildren();
  const owner=pool.user.id,token=activeToken,route=location.hash;
  let filters=appId?{appId}:{},items=[],after=null,timer,observer;
  let target=null,receipt=null,writing=false;
  const session=approvalSession={review,visibility,sync,dispose(){
    stopClock();
    if(!$('#fields .apPage'))return;
    $('#fields').replaceChildren();
    editHandler=null;
    editor.close();
  }};
  const current=()=>session===approvalSession&&pool?.user.id===owner&&isAdmin()&&location.hash===route&&
    activeToken===token&&sessionStorage.getItem(tokenKey)===token;
  const live=()=>current()&&!document.hidden;
  const active=root=>live()&&$('#warning').hidden&&editor.open&&root?.isConnected;
  const control=(id,label,style='')=>`<button type="button" id="ap${id}" class="${style}">${label}</button>`;
  const back=()=>direct?'':control('Back','返回列表','simple');
  const path=action=>appEndpoint(target.appId,'jobs/'+encodeURIComponent(target.id)+'/'+action);
  function stopClock(){
    clearInterval(timer);
    observer?.disconnect();
    observer=null;
  }
  function screen(key,title,html,label,handler){
    stopClock();
    session.reject=null;
    edit(title,`<div class="apPage" id="ap${key}" tabindex="-1">${html}</div>`,label,handler);
    const root=$('#ap'+key);
    if($('#apBack'))$('#apBack').onclick=()=>list();
    root.focus({preventScroll:true});
    return root;
  }
  function visibility(hidden){
    if(!editor.open||!$('#fields .apPage'))return;
    if(hidden){
      items=[];
      screen('Cleared','应用审批','已隐藏审批内容，返回后需重新核对。');
    }else sync();
  }
  function offline(){
    if($('#apOffline'))return;
    items=[];
    const note=receipt?'审批决定可能已经送达。恢复连接后请查询处理结果，系统不会重新提交。':
      target?'恢复连接后将重新读取这条记录。如仍待审批，请重新核对指令。':'恢复连接后将按已提交的筛选条件重新查询。';
    screen('Offline','应用审批',`<p role="alert" class="apWarning">控制端同步中断。${note}</p>
      ${control('Reconnect','重新连接','primary')}`);
    const button=$('#apReconnect');
    button.onclick=async()=>{
      if(!live()||syncing||submitting)return;
      button.disabled=true;
      try{await refresh(false);}finally{button.disabled=false;}
    };
  }
  // The state preview is bounded. Absence from it is not proof of withdrawal.
  function closed(){
    const job=pool.jobs.find(j=>j.id===target.id&&j.appId===target.appId);
    return !!appById(target.appId)?.revokedAt||!!job&&job.status!=='pending';
  }
  function sync(){
    if(!current())return resetApprovals();
    if(document.hidden||!editor.open||!$('#fields .apPage'))return;
    if(!$('#warning').hidden)return offline();
    if($('#apCleared,#apOffline')){
      if(receipt)unknown();
      else if(target)read();
      else list();
    }else if($('#apReview')&&closed())read();
  }
  function failure(message,retry){
    screen('Error','需要重新核对',`<p class="apWarning" role="alert">${esc(message)}</p>
      <div class="apBar">${back()}${control('Retry','重新查询')}</div>`);
    $('#apRetry').onclick=retry;
  }
  function locate(job){
    return {id:job.id,appId:job.appId,capability:job.capability,requestId:job.requestId};
  }
  // Use the server's time plus elapsed time, allowing for network latency
  // conservatively. An intervening fresher state may have moved past expiry.
  function serverClock(now,start){
    return ()=>Math.max(now+performance.now()-start,pool?.now||0);
  }
  function deadline(ms){
    return `<div class="apDue" data-expires="${ms}">
      <strong>${icon('clock')}<span></span></strong><small>${esc(clock(ms))} 到期</small></div>`;
  }
  function updateTime(el,now){
    const left=Number(el.dataset.expires)-now;
    const seconds=Math.ceil(left/1000);
    const row=el.closest('.apRow')||el;
    const urgent=String(left<=600000);
    if(row.dataset.urgent!==urgent)row.dataset.urgent=urgent;
    const counter=el.querySelector('span');
    const value=left<=0?'已到期':
      `剩余 ${Math.floor(seconds/60)}:${String(seconds%60).padStart(2,'0')}`;
    if(counter.textContent!==value)counter.textContent=value;
    if(left<=0&&row!==el)row.querySelector('button').disabled=true;
  }
  function row(job){
    return `<article class="apRow" data-job="${esc(job.id)}">
      <div><div class="apTitle"><strong>${esc(job.name)}</strong>${job.desktop?'<span class="apTag">独占桌面</span>':''}</div>
        <small>${esc(job.appId)} · ${esc(job.capability)}</small>
        <p>原请求号　<bdi>${esc(job.requestId)}</bdi></p></div>
      <div class="apRoute"><strong>${esc(job.agent)}</strong><small>${job.byRole?'岗位':'智能体'} · ${esc(clock(job.createdAt))} 提交</small></div>
      ${deadline(job.expiresAt)}${button('appReview',job.id,'审核请求')}
    </article>`;
  }
  function filterPanel(){
    const text=(id,label,hint)=>`<label>${label}<input id="ap${id}" placeholder="${hint}" spellcheck="false" autocapitalize="off"></label>`;
    return `<div id="apFilters">
      <div class="apInputs">
        <label>来源应用<select id="apApp">${option('','全部应用')+pool.apps.map(a=>option(a.id,a.name+' · '+a.id+(a.environment?' · '+appEnvironments[a.environment]:''))).join('')}</select></label>
        ${text('Capability','能力 ID','精确匹配')}
        ${text('Request','原请求号','区分大小写')}
      </div>
      <div class="apBar"><label class="tick"><input type="checkbox" id="apUrgent">10 分钟内到期</label>
        <label class="tick"><input type="checkbox" id="apDesktop">独占桌面</label>
        <div class="apTools">${control('Reset','重置','simple')}${control('Search',icon('searchIcon')+'查询','primary')}</div>
      </div></div>`;
  }
  function bindFilters(root){
    $('#apApp').value=filters.appId||'';
    $('#apCapability').value=filters.capability||'';
    $('#apRequest').value=filters.requestId||'';
    $('#apUrgent').checked=!!filters.urgent;
    $('#apDesktop').checked=!!filters.desktop;
    $('#apFilters').oninput=()=>{
      stopClock();
      $('#apSummary')?.remove();
      $('#apRows').innerHTML='<p class="apEmpty">筛选条件已改变，点击查询查看匹配的请求。</p>';
    };
    // Keep unsubmitted values out of the URL, even on a visibility refresh.
    const search=()=>{
      const next={};
      for(const [key,id] of [['appId','App'],['capability','Capability'],['requestId','Request']]){
        const field=$('#ap'+id);
        const value=field.value;
        if(!value)continue;
        if(!safeId(value)){
          $('#apRows').innerHTML='<p id="apError" class="apWarning" role="alert">请输入有效 ID 或原请求号，限 1 至 64 个字母、数字、下划线和短横线，须以字母或数字开头。请勿输入令牌。</p>';
          field.focus();
          return;
        }
        next[key]=value;
      }
      if($('#apUrgent').checked)next.urgent='1';
      if($('#apDesktop').checked)next.desktop='1';
      filters=next;
      return list();
    };
    $('#apReset').onclick=()=>{filters={};list();};
    $('#apSearch').onclick=search;
    root.onkeydown=e=>{
      if(e.key==='Enter'&&!e.isComposing&&e.target.matches('input:not([type=checkbox])')){
        e.preventDefault();
        search();
      }
    };
  }
  function safeId(value){
    return portalId.test(value)&&!/cp_[a-z0-9_-]{43}/i.test(value)&&value!==activeToken;
  }
  function readError(err){
    return err.status||err.name==='Error'?err.message:'暂时无法连接控制端，请检查网络后重新查询。';
  }
  async function list(more=false,notice=''){
    if(!live()||writing)return;
    if(filters.appId&&!safeId(filters.appId)){
      filters={};
      return failure('该应用 ID 无效或疑似令牌，已停止查询。',()=>list());
    }
    target=receipt=null;
    const scroll=more?editor.scrollTop:0;
    if(!more){items=[];after=null;}
    const params=new URLSearchParams(filters);
    if(after)params.set('after',after);
    const loading=screen('Loading','应用审批中心','正在查询待审批请求…');
    const start=performance.now();
    try{
      const result=await request('apps/approvals'+(params.size?'?'+params:''));
      if(!active(loading))return;
      const {total,urgent,desktop,now}=result;
      const time=serverClock(now,start);
      const merged=new Map(items.map(j=>[j.id,j]));
      for(const j of result.items)merged.set(j.id,j);
      items=Array.from(merged.values());
      after=result.nextAfter;
      const metric=(name,num)=>`<div><span>${name}</span><strong>${appCount(num)}</strong></div>`;
      const root=screen('List','应用审批中心',`
        ${notice?`<p class="apGood" role="status">${esc(notice)}</p>`:''}
        <div id="apSummary">${metric('待审批',total)}${metric('10 分钟内到期',urgent)}${metric('独占桌面',desktop)}</div>
        ${filterPanel()}
        <section id="apRows">
          <div class="apBar"><small>最早到期优先 · ${esc(clock(now))} 统计</small>${control('Refresh',icon('refresh')+'刷新','simple')}</div>
          ${items.map(row).join('')||'<p class="apEmpty">没有匹配的待审批请求</p>'}
          ${after?control('More','加载更多 · 已载入 '+items.length+' 项'):''}
        </section>`);
      bindFilters(root);
      $('#apRefresh').onclick=()=>list();
      if(after)$('#apMore').onclick=()=>list(true);
      editor.scrollTop=scroll;
      // On long lists update only the viewport and its immediate neighbours.
      const deadlines=new Set();
      observer=new IntersectionObserver(entries=>{
        for(const entry of entries){
          if(entry.isIntersecting)deadlines.add(entry.target);
          else deadlines.delete(entry.target);
        }
        tick();
      },{root:editor,rootMargin:'120px'});
      const tick=()=>{
        const now=time();
        for(const el of deadlines)updateTime(el,now);
      };
      const at=time();
      for(const el of root.querySelectorAll('[data-expires]')){
        updateTime(el,at);
        observer.observe(el);
      }
      timer=setInterval(tick,1000);
    }catch(err){
      if(!active(loading))return;
      screen('List','应用审批中心',`${notice?`<p class="apGood">${esc(notice)}</p>`:''}${filterPanel()}
        <div id="apRows"><p class="apWarning" id="apError">${more?'列表可能有变动，请从第一页重新查询。':''}${esc(readError(err))}</p>
        ${control('Retry','从头查询')}</div>`);
      bindFilters($('#apList'));
      $('#apRetry').onclick=()=>list();
    }
  }
  function review(id){
    const job=items.find(j=>j.id===id);
    if(!job||!$('#apRows'))return;
    target=locate(job);
    items=[];
    return read();
  }
  async function read(){
    if(!live()||writing)return;
    const root=screen('Loading','应用审批','正在核对当前状态…');
    const start=performance.now();
    try{
      const job=await request(path('review'));
      if(!active(root))return;
      if(job.id!==target.id||job.appId!==target.appId||target.capability&&target.capability!==job.capability||
        target.requestId&&target.requestId!==job.requestId)throw Error('请求信息已变化，请返回列表重新选择。');
      target=locate(job);
      if(record||receipt||job.status!=='pending')return resultPage(job);
      if(closed())throw Error('该请求的状态已变化，请重新查询审批记录。');
      if(!job.rule?.approval||job.rule.id!==job.capability||!job.prompt?.trim()||!Number.isFinite(job.expiresAt))
        throw Error('指令或授权信息缺失，请重新查询。');
      inspect(job,serverClock(job.now,start));
    }catch(err){
      if(!active(root))return;
      if(receipt)return unknown(readError(err));
      failure(readError(err),read);
    }
  }
  function identity(job){
    const app=appById(job.appId);
    return infoRows({'来源应用':job.name+' · '+job.appId,
      ...(app&&(app.platform||app.ownerLabel||app.environment)?{'当前应用资料':appLabels(app).join(' · ')}:{}),
      '原请求号':job.requestId,'任务 ID':job.id,
      '提交时间':date(job.createdAt),'能力 ID':job.capability});
  }
  function setupReading(root,prompt){
    showReviewText(prompt);
    const boxes=[...root.querySelectorAll('.approvalText,.controlText')];
    const toggle=root.querySelector('#apExpand');
    for(const [i,box] of boxes.entries()){
      box.id=i?'apAnnotated':'apOriginal';
      box.setAttribute('role','region');
      box.setAttribute('aria-label',i?'标注隐形和方向控制字符的指令':'原始任务指令');
    }
    toggle.setAttribute('aria-controls',boxes.map(box=>box.id).join(' '));
    function measure(){
      const expanded=root.classList.contains('apExpanded');
      let overflow=false;
      for(const box of boxes){
        const longer=box.scrollHeight>box.clientHeight+1;
        if(longer)box.tabIndex=0;
        else box.removeAttribute('tabindex');
        overflow||=longer;
      }
      toggle.hidden=!expanded&&!overflow;
    }
    toggle.onclick=()=>{
      const expanded=root.classList.toggle('apExpanded');
      toggle.setAttribute('aria-expanded',String(expanded));
      toggle.textContent=expanded?'收起全文':'展开全文';
      measure();
    };
    measure();
    observer=new ResizeObserver(measure);
    for(const box of boxes)observer.observe(box);
  }
  function inspect(job,time){
    const rule=job.rule;
    const root=screen('Review','审核外部任务',`
      <div class="apBar">${back()}${deadline(job.expiresAt)}</div>
      <section class="apBox">${identity(job)}</section>
      <section class="apBox"><div class="apBar"><h3>授权范围</h3>
        <span class="apTag" data-available="${rule.availability==='ready'}">${esc(capStatusNames[rule.availability]||'待确认')}</span></div>
        ${appById(job.appId)?.submissionsPaused?'<p class="apWarning">应用已暂停新单。此请求此前已受理，批准后仍可执行。</p>':''}
        ${infoRows({'任务范围':rule.description,'允许设备':rule.nodes.map(id=>agentWithId(findNode(id)?.name,id)).join('、'),'派单方式':(rule.byRole?'岗位 ':'指定智能体 ')+rule.agent,
          '所需技能':rule.skill||'不限','节点标签':rule.tag||'不限','独占桌面':rule.desktop?'是':'否','超时限制':rule.timeoutSec+' 秒'})}</section>
      <div class="apBar"><h3>完整任务指令</h3>
        <button type="button" id="apExpand" class="simple" aria-expanded="false" hidden>展开全文</button></div>
      <pre dir="auto" class="approvalText"></pre>
      <p class="apWarning">指令来自外部平台，批准后将进入队列，可能产生费用和实际操作。请求或令牌到期时自动取消待审请求。</p>
      <label class="tick"><input name="checked" type="checkbox" required>已核对指令和可能的外部影响</label>
      ${button('appReject',job.id,'拒绝请求','danger')}`,'批准并排队',()=>submit('approve'));
    setupReading(root,job.prompt);
    const checked=root.querySelector('[name=checked]');
    $('#save').disabled=true;
    checked.onchange=()=>{$('#save').disabled=!checked.checked;};
    function valid(){
      if(!active(root))return false;
      if(time()<job.expiresAt)return true;
      failure('审批期限已到，请重新查询处理结果。',read);
      return false;
    }
    const tick=()=>{if(valid())updateTime(root.querySelector('[data-expires]'),time());};
    timer=setInterval(tick,500);
    tick();
    function submit(action){
      if(!valid()||writing||action==='approve'&&!checked.checked)return;
      return decide(action);
    }
    session.reject=async id=>{
      if(id!==job.id||submitting||!valid()||!confirm('确定拒绝此请求？提交方可查看取消状态。'))return;
      submitting=true;
      try{await submit('reject');await refresh();}
      finally{submitting=false;}
    };
  }
  function matched(decision){
    return !!receipt&&decision?.decisionId===receipt.id&&decision.action===receipt.action;
  }
  async function decide(action){
    receipt={id:crypto.randomUUID(),action};
    writing=true;
    const root=screen('Sending','提交审批决定','正在提交，请勿重复操作…');
    try{
      const data=await request(path(action),{decisionId:receipt.id});
      if(!active(root))return;
      if(data.id!==target.id||!matched(data.decision))return unknown();
      const notice=action==='approve'?'任务已批准，请在任务队列中查看状态':'已拒绝外部请求';
      writing=false;
      receipt=null;
      if(direct){editor.close();toast(notice);}
      else await list(false,notice);
    }catch(err){
      if(active(root))unknown(err.status===409?'任务状态或授权可能已变化。':'');
    }finally{
      writing=false;
      if(live()&&$('#apCheck'))$('#apCheck').disabled=false;
    }
  }
  function unknown(message=''){
    screen('Unknown','核对审批结果',`<p class="apWarning">${esc(message)} 这次${receipt.action==='approve'?'批准':'拒绝'}的结果尚未核实。请查询审批记录，系统不会自动重提。</p>
      ${infoRows({'应用 ID':target.appId,'原请求号':target.requestId,'任务 ID':target.id,'本次审批编号':receipt.id})}
      ${control('Check','查询审批结果','primary')}`);
    $('#apCheck').disabled=writing;
    $('#apCheck').onclick=read;
  }
  function resultPage(job){
    const d=job.decision,match=matched(d),pending=job.status==='pending';
    const conclusion=match?'审批编号一致，已确认本次'+(d.action==='approve'?'批准':'拒绝')+'。':
      pending?'当前仍待审批。未查到本次决定，请先重新核对完整请求。':
      d?receipt?'已记录其他决定，未匹配本次审批编号。':'已查到审批决定。':
      '没有可核对的审批决定。自动排队、超时、撤销或早期任务可能没有记录，不能据此判断谁批准或拒绝。';
    const root=screen('Result','审批记录',`<p class="${match||!receipt&&d?'apGood':'apWarning'}">${conclusion}</p>
      ${identity(job)}
      ${infoRows({'当前状态':states[job.status],'审批决定':d?d.action==='approve'?'批准':'拒绝':'无记录',
        ...(d?{'处理人':d.actor,'处理时间':date(d.at),'审批编号':d.decisionId}:{}),
        ...(receipt&&!match?{'本次审批编号':receipt.id}:{})})}
      <div class="apBar">${back()}${pending&&!record?control('Reopen','重新核对请求'):''}${control('Check','再次查询')}</div>`);
    root.dataset.match=String(match);
    $('#apCheck').onclick=read;
    if($('#apReopen'))$('#apReopen').onclick=()=>{receipt=null;read();};
  }
  if(direct)target=locate(direct);
  if(!$('#warning').hidden)offline();
  else if(target)read();
  else list();
}
