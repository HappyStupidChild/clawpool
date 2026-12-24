'use strict';

// Only a request ID survives reload. Instructions and selections are scoped to
// this dialog. All responses are tied to both the current user and view.
let scheduleSession=null;
function resetSchedules(){
  const view=scheduleSession;
  if(!view)return;
  scheduleSession=null;
  if(selected?.fromSchedule)selected=null;
  view.dispose();
  view.dialog.close();
  view.dialog.remove();
}
function scheduleKey(){return 'clawpoolSchedule.'+pool.user.id;}
function updateScheduleEntry(){
  const entry=$('#openSchedules');
  entry.hidden=!pool || page!=='jobs' || role()==='viewer';
  const pending=!entry.hidden && !!sessionStorage.getItem(scheduleKey());
  entry.classList.toggle('unconfirmed',pending);
  const count=!entry.hidden && pool.scheduleReviewCount || 0;
  const badge=$('#scheduleCount');
  badge.hidden=!count;
  badge.textContent=count?(count>99?'99+':count):'';
  entry.title='定时派单'+(count?'，待复核 '+count+' 份':'')+(pending?'，创建结果待确认':'');
  entry.setAttribute('aria-label',entry.title);
  scheduleSession?.syncCount();
}
function openSchedules(initialId='',initialDraft){
  if(!pool || role()==='viewer' || (!initialId && !['jobs','workbench','automation'].includes(page)))return;
  if(scheduleSession?.dialog.open){
    if(initialId)scheduleSession.readOne(initialId);
    return;
  }
  resetSchedules();
  const owner=pool.user.id,asRole=role(),employee=asRole==='employee',admin=asRole==='admin';
  const storage=scheduleKey();
  const pending=()=>sessionStorage.getItem(storage);
  const forget=id=>{
    if(id===pending())sessionStorage.removeItem(storage);
    updateScheduleEntry();
  };
  const dialog=document.createElement('dialog');
  dialog.id='schedulesDialog';
  dialog.setAttribute('aria-labelledby','scTitle');
  dialog.innerHTML=`
    <div class="dialogHead">
      <div class="scHeading"><span>${icon('clock')}</span>
        <div><h2 tabindex="-1" id="scTitle">定时派单</h2><p id="scCaption"></p></div>
      </div>
      <button type="button" class="simple" aria-label="关闭定时派单" id="scClose">${icon('x')}</button>
    </div>
    <p role="alert" tabindex="-1" id="scError"></p>
    <div class="scBody" tabindex="0" role="region" aria-labelledby="scTitle"></div>
    <div class="scFoot"></div>`;
  document.body.append(dialog);
  const get=selector=>dialog.querySelector(selector);
  const body=get('.scBody'),foot=get('.scFoot'),error=get('#scError');
  const btn=(id,text,cls='',disabled=false)=>`<button type="button" id="sc${id}" class="${cls}" ${disabled?'disabled':''}>${text}</button>`;
  const on=(id,fn)=>{const b=get('#sc'+id);if(b)b.onclick=fn;};
  const session=scheduleSession={dialog,dispose,readOne,syncCount,navigating};
  let edited=null,exit=null;
  let sequence=0,writing=false,scope='mine',listPage=1,reviewOnly=false;
  const active=()=>scheduleSession===session && dialog.open && pool?.user.id===owner && role()===asRole;
  const valid=t=>active() && t===sequence;
  const stateNames={active:'已启用',paused:'已暂停',review:'待复核',finished:'次数用完',archived:'已归档'};
  const stateTag=s=>`<span class="scTag ${esc(s.status)}">${esc(stateNames[s.status]||s.status)}</span>`;
  const weekday='一二三四五六日';
  const workdays=[1,2,3,4,5],daily=[...workdays,6,7];
  const local=Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC';
  const frequency=days=>days.length===7?'每天':days.join()===workdays.join()?'周一至周五':(days.length===1?'每周':'周')+days.map(d=>weekday[d-1]).join('、');
  const target=s=>(s.byRole?(employee?'岗位 ':'角色 '):'智能体 ')+esc(s.agent)+(employee?'':' · '+(s.pin?'指定 '+esc(s.pin):'自动调度'));
  const time=(ms,zone)=>{
    if(ms==null)return '暂无';
    try{return esc(new Intl.DateTimeFormat('zh-CN',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',
      weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(ms).replace(/(\d)(周)/,'$1 $2'));}
    catch{return esc(new Date(ms).toISOString().slice(0,16).replace('T',' '))+' UTC';}
  };
  const rules=`<details class="scRules">
    <summary>执行、费用与异常处理</summary>
    <p>每份计划每天最多触发一次，每次单独创建任务，可能消耗模型额度。跳过的时点也计入总次数。</p>
    <p>错过 10 分钟不补发，排队满 30 分钟未被领取会取消。同一计划不会重叠执行，不自动重试。失败或结果不确定会暂停，需复核后恢复。</p>
    <p>工作日按周一至周五计算，不含法定节假日和调休规则。夏令时跳过的时刻当天不触发，重复时刻只取第一次。</p>
  </details>`;
  const refreshBtn=()=>btn('Refresh',icon('refresh')+'刷新');
  // Retain the actual controls while asking, including incomplete or invalid
  // values. Never cache plan fields in storage or browser history.
  function dismissExit(){
    if(!exit)return;
    const prompt=exit;
    exit=null;
    if(prompt.open)prompt.close();
    prompt.remove();
  }
  function leave(next){
    if(!active()||writing||exit)return;
    if(!edited?.())return next();
    const prompt=exit=document.createElement('dialog');
    prompt.id='scExit';
    prompt.setAttribute('aria-labelledby','scExitTitle');
    prompt.setAttribute('aria-describedby','scExitHint');
    prompt.innerHTML=`<h2 id="scExitTitle">计划尚未启用</h2>
      <p id="scExitHint">离开会丢失本次填写的内容。已有计划不受影响。</p>
      <div><button type="button" id="scKeep" class="primary" autofocus>${get('#scConsent')?'继续核对':'继续填写'}</button>
        ${btn('Discard','放弃更改')}</div>`;
    document.body.append(prompt);
    prompt.onclose=()=>{if(exit===prompt)dismissExit();};
    prompt.querySelector('#scKeep').onclick=dismissExit;
    prompt.querySelector('#scDiscard').onclick=()=>{
      if(!active()||writing||exit!==prompt)return;
      dismissExit();
      next();
    };
    prompt.showModal();
  }
  function navigating(event){
    if(!active()||writing||!edited?.())return false;
    const destination=location.hash;
    history.replaceState(history.state,'',event.oldURL);
    leave(()=>{
      resetSchedules();
      location.hash=destination;
    });
    return true;
  }
  function beforeUnload(event){
    if(active()&&!writing&&edited?.()){event.preventDefault();event.returnValue=true;}
  }
  function dispose(){
    dismissExit();
    edited=null;
    window.removeEventListener('beforeunload',beforeUnload);
    if(targetPicker&&dialog.contains(targetPicker.container))resetTargetPicker();
    sequence++;
    window.removeEventListener('online',reconnect);
    dialog.replaceChildren();
  }
  function screen(title,caption,html,actions=''){
    if(targetPicker&&dialog.contains(targetPicker.container))resetTargetPicker();
    edited=null;
    session.syncEmployee=null;
    error.textContent='';
    get('#scTitle').textContent=title;
    get('#scCaption').textContent=caption;
    get('#scClose').disabled=writing;
    body.innerHTML=html;
    body.scrollTop=0;
    foot.innerHTML=actions;
    get('#scTitle').focus({preventScroll:true});
    on('List',()=>leave(()=>showList()));
    on('Receipt',()=>lookup());
    return ++sequence;
  }
  function fail(message){
    error.textContent=message;
    error.focus({preventScroll:true});
  }
  function reconnect(){
    if(active() && !writing && pending() && get('#scReceipt'))lookup();
  }
  function loading(text,back=true){
    return screen('定时派单','按所选时区执行',`<p role="status" class="scEmpty">${text}</p>`,back?btn('List','返回列表'):'');
  }
  function readError(err,retry,back=true){
    screen('定时派单','读取失败','',(back?btn('List','返回列表'):'')+btn('Retry','重新读取','primary'));
    fail(err.status?err.message:'无法连接控制端，请检查网络后再试。');
    on('Retry',retry);
  }
  dialog.oncancel=e=>{
    if(writing||edited?.()){
      e.preventDefault();
      leave(resetSchedules);
    }
  };
  dialog.onclose=()=>{if(scheduleSession===session)resetSchedules();};
  on('Close',()=>leave(resetSchedules));
  dialog.showModal();
  window.addEventListener('beforeunload',beforeUnload);
  window.addEventListener('online',reconnect);

  function planCard(s){
    const next=s.nextAt!=null && s.status==='active'?'下次 '+time(s.nextAt,s.zone):'已用 '+s.used+' / '+s.limit+' 次';
    return `<button type="button" class="scCard" data-schedule="${esc(s.id)}">
      <span class="scWhen"><strong>${esc(s.time)}</strong><small>${frequency(s.days)}</small></span>
      <span class="scSummary"><strong>${esc(s.name)}</strong>
        <small>${target(s)}${scope==='all'?' · '+esc(s.owner):''}</small>
      </span>
      <span class="scDue"><span>${next}</span><small>${esc(s.zone)}${s.status==='active'?' · '+s.used+' / '+s.limit+' 次':''}</small></span>
      ${stateTag(s)}${icon('next')}
      ${s.reason?`<span class="scReason">${esc(s.reason)}</span>`:''}
    </button>`;
  }
  function syncCount(){
    if(active())session.syncEmployee?.();
    const control=get('#scReviewOnly');
    if(!active() || !control)return;
    const count=pool.scheduleReviewCount||0;
    control.textContent='待复核 '+count;
    control.classList.toggle('needsReview',!!count);
    control.setAttribute('aria-pressed',String(reviewOnly));
    control.title=reviewOnly?'取消筛选':admin?'筛选全部用户的待复核计划':'筛选自己的待复核计划';
  }
  async function showList(nextScope=scope,nextPage=listPage,filter=reviewOnly){
    if(!active() || writing)return;
    const ticket=loading('正在读取计划…',false);
    let data;
    try{
      data=await request('schedules?scope='+nextScope+'&page='+nextPage+(filter?'&status=review':''));
      if(!Array.isArray(data.items))throw Error();
    }catch(e){
      if(valid(ticket))readError(e,()=>showList(nextScope,nextPage,filter),false);
      return;
    }
    if(!valid(ticket))return;
    const pages=Math.max(1,Math.ceil(data.total/20));
    // Reviews can leave the filtered list while a detail view is open.
    if(nextPage>pages)return showList(nextScope,pages,filter);
    listPage=data.page;scope=nextScope;reviewOnly=filter;
    const tabs=admin?`<div class="scTabs">
      <button type="button" id="scMine" aria-pressed="${scope==='mine'}">我的计划</button>
      <button type="button" id="scAll" aria-pressed="${scope==='all'}">全部计划</button>
    </div>`:'<strong>我的计划</strong>';
    const note=scope==='all'?'管理员可暂停他人的计划。恢复和归档由创建人处理。':'每人最多保留 20 份未归档计划，次数用完后仍占名额。';
    screen('定时派单',pool.demo?'模拟环境 · 请勿使用真实业务内容':'按所选时区执行 · 每份计划每天最多一次',`
      <div class="scRow scActions">${tabs}<div class="tools">${refreshBtn()}${btn('New',icon('add')+'新建计划','primary',!!pending())}</div></div>
      ${pending()?`<div class="scRow scWarning">上次创建尚未确认，请先查询。${btn('Receipt','查询回执')}</div>`:''}
      <div class="scRow scFilter">${btn('ReviewOnly','待复核')}
        <p>${reviewOnly?'仅显示待复核计划，再次点击可取消筛选。':'共 '+data.total+' 份 · '+note}</p></div>
      <div id="scListBody">${data.items.map(planCard).join('')||`<div class="scEmpty">
        ${icon('clock')}<h3>${data.total?'本页没有计划':reviewOnly?'没有待复核计划':'还没有定时计划'}</h3>
        ${reviewOnly?'':'<p>新建一份晨报或周报，选择智能体与执行时间。预览并确认后才会自动派单。</p>'}</div>`}</div>
      ${rules}`,
      pages>1?btn('Prev','上一页','',listPage===1)+'第 '+listPage+' / '+pages+' 页'+btn('Next','下一页','',listPage>=pages):'');
    on('New',()=>{if(active() && !pending())composeSchedule();});
    on('Refresh',()=>showList());
    syncCount();
    on('ReviewOnly',()=>showList(admin?'all':'mine',1,!reviewOnly));
    on('All',()=>showList('all',1,false));
    on('Mine',()=>showList('mine',1,false));
    on('Prev',()=>showList(scope,listPage-1));
    on('Next',()=>showList(scope,listPage+1));
    for(const card of dialog.querySelectorAll('[data-schedule]'))card.onclick=()=>readOne(card.dataset.schedule);
  }
  function slotList(slots,zone){
    // Convert each server-provided instant independently. Offsets can
    // change over a single preview when daylight saving starts or ends.
    const other=zone!==local;
    return `<div class="scTimes">
      <div class="scRow"><h3>接下来 ${slots.length} 次</h3><span>${esc(zone)}</span></div>
      ${other?`<p>第二行是当前设备时间（${esc(local)}），派单仍按计划时区执行。</p>`:''}
      <ol>${slots.map(ms=>`<li>${icon('clock')}<div>${time(ms,zone)}${other?`<small>本地 ${time(ms,local)}</small>`:''}</div></li>`).join('')}</ol>
    </div>`;
  }
  function overviewCard(s){
    return `<div class="scBox">
      <div class="scRow"><h3>${esc(s.name)}</h3>${s.status?stateTag(s):''}</div>
      <p>${frequency(s.days)} ${esc(s.time)} · ${esc(s.zone)} · ${s.used!=null?'已用 '+s.used+' / ':'共 '}${s.limit} 次</p>
      <p>${target(s)}</p>
      ${s.owner?`<p>创建人 ${esc(s.owner)} · ${time(s.createdAt,s.zone)}</p>`:''}
    </div>`;
  }
  async function readOne(id){
    if(!active() || writing)return;
    const ticket=loading('正在读取计划详情…');
    let s;
    try{s=await request('schedules/'+encodeURIComponent(id));}
    catch(e){if(valid(ticket))readError(e,()=>readOne(id));return;}
    if(valid(ticket))detail(s);
  }
  function detail(s,notice=''){
    const own=s.owner===owner;
    const resume=own && ['paused','review'].includes(s.status) && s.used<s.limit;
    const archive=own && s.status!=='archived'?btn('Archive','归档','simple'):'';
    const closed=own && ['finished','archived'].includes(s.status);
    const unsettled=s.runs.some(r=>['queued','running','review'].includes(r.status));
    const canCopy=closed && !unsettled && !pending() && typeof s.prompt==='string';
    const actions=[
      (own || admin) && s.status==='active'?btn('Pause','暂停计划'):'',
      resume?btn('Resume','复核并恢复','primary',!s.slots?.length):'',
      canCopy?btn('Copy',icon('copy')+'复制为新计划','primary'):''
    ].join('');
    const records=s.runs.map(run=>`<li>
      <span>${time(run.dueAt,s.zone)}</span>
      ${run.status==='skipped'?'<span class="scTag paused">已跳过</span>':pill(run.status)}
      ${run.jobId?button('job',run.jobId,'任务详情','simple'):''}
      ${run.reason?`<p>${esc(run.reason)}</p>`:''}
    </li>`).join('');
    screen('计划详情',own?'我的计划':'管理员视图 · 仅可暂停他人计划',`
      <div class="scRow scActions">${btn('List','‹ 返回列表','simple')+refreshBtn()}</div>
      ${notice?`<p role="status" class="scSuccess">${esc(notice)}</p>`:''}
      ${overviewCard(s)}
      ${employee?'<p id="scAccess" class="scWarning" role="status" hidden>当前未获此目标的派单权限。请联系管理员恢复授权，或将旧计划归档后另选目标。</p>':''}
      ${s.reason?`<p class="scWarning">${esc(s.reason)}</p>`:''}
      ${s.status==='finished'?'<p class="scTip">「次数用完」只表示派单次数已用完。末次任务可能还在排队或执行，请在运行记录中核对结果。</p>':''}
      ${closed && unsettled?'<p class="scTip">还有排队、执行中或待核查的任务。处理完毕后刷新详情，即可复制为新计划。</p>':''}
      ${closed && pending()?'<p class="scTip">上次创建尚未确认，请先返回列表查询回执。</p>':''}
      ${s.status==='active' && s.slots?.length?slotList(s.slots,s.zone):''}
      ${resume && !s.slots?.length?'<p>暂无可恢复的时点，请检查历史记录及剩余次数。</p>':''}
      ${own?`<details class="scPrompt"><summary>计划指令</summary><pre>${esc(s.prompt)}</pre></details>`:'<p class="scTip">此处不展示他人的计划指令。</p>'}
      <h3>运行记录 · ${s.runs.length} 次</h3>
      ${records?`<p class="scTip">按计划时区 ${esc(s.zone)} 显示，最新记录在前。</p><ul class="scRuns">${records}</ul>`:
        '<p class="scTip">还没有运行记录，触发后可在这里跟踪任务。</p>'}
      ${rules}`,archive || actions?`<span>${archive}</span><div class="tools">${actions}</div>`:'');
    if(employee){
      session.syncEmployee=()=>{
        const allowed=employeeAllowed(s.agent,s.byRole);
        get('#scAccess').hidden=allowed;
        if(resume)get('#scResume').disabled=!allowed||!s.slots?.length;
      };
      session.syncEmployee();
    }
    on('Refresh',()=>readOne(s.id));
    on('Pause',()=>confirmStop(s,'pause'));
    on('Archive',()=>confirmStop(s,'archive'));
    on('Resume',()=>preview(s,s.slots,true));
    on('Copy',()=>{if(active() && canCopy && !pending())composeSchedule(s,true);});
  }
  function confirmStop(s,verb){
    const archive=verb==='archive';
    screen(archive?'归档计划':'暂停计划','复核目标和影响',overviewCard(s)+`
      <div class="scWarning"><strong>${archive?'归档后无法恢复，历史记录保留。':'暂停后只可由创建人恢复。'}</strong>
        <p>本计划不再派发新任务，将撤回排队任务。已开始的执行仍会继续。</p></div>`,
      btn('Back','返回')+btn('Confirm',archive?'确认归档':'确认暂停','primary'));
    on('Back',()=>detail(s));
    on('Confirm',()=>mutate(s,verb));
  }
  async function mutate(s,verb){
    if(writing || !active())return;
    writing=true;
    const ticket=loading('正在提交变更，请勿重复操作…',false);
    let result;
    try{
      const body={revision:s.revision};
      if(verb==='resume')Object.assign(body,{confirm:true,expectedNextAt:s.slots[0]});
      result=await request('schedules/'+encodeURIComponent(s.id)+'/'+verb,body);
      if(result?.id!==s.id)throw Error();
    }catch(e){
      if(!valid(ticket))return;
      writing=false;
      screen('请核对计划状态','未自动重试','',btn('List','返回列表')+btn('Check','读取最新状态','primary'));
      fail(e.status?e.message:'连接中断，无法确定变更结果。请重新读取状态。');
      on('Check',()=>readOne(s.id));
      return;
    }
    if(!valid(ticket))return;
    writing=false;
    detail(result,({archive:'计划已归档',pause:'计划已暂停',resume:'计划已恢复'})[verb]);
    refresh(false);
  }


  // Inventory can outlive a removed Worker. Offline registered devices
  // remain selectable for a future run.
  function registered(){
    if(!Array.isArray(pool.registeredNodes))return pool.nodes;
    const ids=new Set(pool.registeredNodes);
    return pool.nodes.filter(n=>ids.has(n.id));
  }
  // Authorization and routing use stable IDs. Different Macs may display
  // different names for the same ID, or share a name across distinct IDs.
  function targets(byRole,pin){
    return taskTargetChoices(registered(),{byRole,pin}).groups;
  }
  function scopeNote(group,byRole,pin){
    if(!group)return '当前清单中没有匹配的目标，请核对接单授权。';
    const devices=[...group.nodes];
    const names=group.names.size>1?'同一 ID 在不同设备上的名称不同。':'';
    const detail=devices.length<=3?devices.join('、'):devices.slice(0,3).join('、')+' 等 '+devices.length+' 台';
    return names+'设备范围内已发现 '+detail+'。'+(pin?'仅派给指定设备。':
      '触发时按'+(byRole?'岗位':'智能体 ID')+'自动匹配。需固定设备时请在派单内容中选择。');
  }
  function composeSchedule(draft,copied=false){
    const zones=[...new Set([local,'Asia/Shanghai','Asia/Hong_Kong','Asia/Tokyo','Asia/Singapore','Europe/London',
      'America/New_York','America/Los_Angeles','UTC',...(Intl.supportedValuesOf?.('timeZone')||[])])];
    if(draft?.zone && !zones.includes(draft.zone))zones.push(draft.zone);
    const days=draft?.days||workdays;
    const ticket=screen('新建计划','填写内容 · 预览时间 · 确认启用',`
      ${copied?'<div class="scBox" id="scDraft" role="status"><strong>这是新草稿，次数重新计算，核对后再启用。</strong><p>原计划与运行记录保持不变。</p></div>':''}
      <form id="scForm" autocomplete="off">
        <section class="scFields">
          <div class="scRow"><h3>派单内容</h3>${btn('Template',icon('copy')+'个人模板','simple')}</div>
          <div id="scTemplates" hidden></div>
          <label>计划名称<input name="name" required maxlength="40" placeholder="例如，工作日早报" value="${esc(draft?.name)}"></label>
          ${employee?'':`<label>设备范围<select name="pin">${option('','自动调度 · 全部匹配设备')+registered().map(n=>
            option(n.id,[n.name,n.id,nodeStates[nodeStatus(n)]].filter(Boolean).join(' · '))).join('')}</select></label>`}
          ${employee?employeeFields('mode'):`<div class="pair">
            <label>派单方式<select name="mode"><option value="agent">指定智能体</option><option value="role">按角色</option></select></label>
            <label><span id="scAgentLabel">智能体</span><select name="agent" required></select></label>
          </div>`}
          <p id="scTargetNote"></p>
          <label>任务指令<textarea name="prompt" rows="5" required maxlength="16000" placeholder="整理 {{date}} 的项目进展，列出风险和建议。"></textarea></label>
          <div class="scRow scInsert">${btn('Date','插入 {{date}}','simple')}<p>替换为当地计划日期 YYYY-MM-DD</p></div>
        </section>
        <section class="scFields">
          <h3>执行时间</h3>
          <fieldset class="scFrequency">
            <legend>重复日期</legend>
            <div class="scTabs">${btn('Daily','每天')+btn('Work','工作日')+btn('Custom','自选')}</div>
            <div class="scDays">${daily.map(d=>`<label><input type="checkbox" name="days" value="${d}" aria-label="周${weekday[d-1]}" ${days.includes(d)?'checked':''}><span>${weekday[d-1]}</span></label>`).join('')}</div>
            <p>周一至周五为工作日，不随节假日调休。</p>
          </fieldset>
          <label>时区<select name="zone">${zones.map(z=>option(z,z+(z===local?' · 当前时区':''))).join('')}</select></label>
          <div class="pair">
            <label>当地时间<input type="time" name="time" required step="60" value="${esc(draft?.time||'09:00')}"></label>
            <label>总次数（1 至 90）<input name="limit" type="number" inputmode="numeric" required min="1" max="90" value="${draft?.limit??5}"></label>
          </div>
          <div class="scBox"><strong>预览不会创建任务</strong><p>每个时点最多派发一次，跳过也计次。请勿填写密码、令牌或隐私信息。执行可能产生费用。</p></div>
          ${rules}
        </section>
      </form>`,btn('List','返回列表')+'<button type="submit" id="scPreview" class="primary" form="scForm">预览计划'+icon('next')+'</button>');
    const f=get('#scForm'),fields=f.elements;
    fields.prompt.value=draft?.prompt||'';
    f.oninput=()=>{error.textContent='';};
    const dayBoxes=[...f.querySelectorAll('[name=days]')];
    const chosen=()=>dayBoxes.filter(x=>x.checked).map(x=>Number(x.value));
    fields.zone.value=draft?.zone || local;
    if(!employee){
      fields.mode.value=draft?.byRole?'role':'agent';
      fields.pin.value=draft?.pin || '';
      if(draft?.pin && !fields.pin.value){
        const missing=new Option(draft.pin+' · 原设备已移除，请重新选择','-');
        missing.disabled=true;
        fields.pin.append(missing);fields.pin.value='-';
        fields.pin.setCustomValidity('原设备已移除，请重新选择设备范围。');
      }
    }
    const byRole=()=>fields.mode.value==='role';
    function targetOptions(preferred){
      const select=fields.agent,mode=byRole();
      const groups=targets(mode,fields.pin.value),choices=[...groups.keys()].sort();
      const label=mode?'路由角色':'智能体';
      get('#scAgentLabel').textContent=label;
      select.innerHTML=option('',choices.length?'请选择'+label:'暂无可选'+label)+choices.map(id=>{
        const {nodes,names}=groups.get(id);
        const title=names.size>1?id+' · 多个名称':agentWithId(names.values().next().value,id);
        return option(id,title+(nodes.size>1?' · '+nodes.size+' 台设备':''));
      }).join('');
      select.value=choices.includes(preferred)?preferred:'';
      select.onchange=()=>{
        get('#scTargetNote').textContent=select.value?scopeNote(groups.get(select.value),mode,fields.pin.value):
          choices.length?'当前范围有 '+choices.length+' 个可选'+label+'。触发前请确保设备在线。':
          mode?'请先在节点管理为智能体设置角色。':'请核对节点接入、智能体授权和暂停状态。';
      };
      select.onchange();
    }
    if(employee){
      const route=bindEmployeeTarget(get('.epControls'),get('#scTargetNote'),draft,true);
      session.syncEmployee=route.sync;
    }else{
      targetOptions(draft?.agent);
      if(draft?.agent && !fields.agent.value)
        get('#scTargetNote').textContent='原目标已不可用，请重新选择设备范围与派单目标。';
      fields.mode.onchange=()=>targetOptions();
      fields.pin.onchange=()=>{fields.pin.setCustomValidity('');targetOptions(fields.agent.value);};
    }
    // Compare at exit instead of relying on input events. Browser autofill,
    // weekday presets and the date-insertion button can update fields silently.
    const snapshot=()=>JSON.stringify([...new FormData(f)]);
    const original=snapshot();
    edited=()=>!!draft||snapshot()!==original;
    function preset(mode){
      error.textContent='';
      for(const [key,id] of [['daily','Daily'],['work','Work'],['custom','Custom']])
        get('#sc'+id).setAttribute('aria-pressed',String(key===mode));
    }
    const syncDays=()=>preset(chosen().length===7?'daily':chosen().join()===workdays.join()?'work':'custom');
    for(const box of dayBoxes)box.onchange=syncDays;
    syncDays();
    on('Daily',()=>{for(const box of dayBoxes)box.checked=true;syncDays();});
    on('Work',()=>{for(const box of dayBoxes)box.checked=workdays.includes(+box.value);syncDays();});
    on('Custom',()=>{
      preset('custom');
      for(const box of dayBoxes)box.checked=false;
      dayBoxes[0].focus();
    });
    on('Date',()=>{
      const p=fields.prompt;
      if(p.value.length-p.selectionEnd+p.selectionStart+8>p.maxLength)return fail('指令过长，请缩短后再插入日期。');
      p.setRangeText('{{date}}',p.selectionStart,p.selectionEnd,'end');p.focus();
    });
    const templates=get('#scTemplates');
    on('Template',async()=>{
      if(!templates.hidden){templates.hidden=true;return;}
      const trigger=get('#scTemplate');
      trigger.disabled=true;
      error.textContent='';
      try{
        const rows=await request('templates');
        if(!valid(ticket) || f.inert)return;
        templates.hidden=false;
        templates.innerHTML=rows.length?`<label>选择个人模板<select id="scPick">${rows.map(t=>option(t.id,t.name)).join('')}</select></label>
          <p>填入将覆盖本次填写的名称与指令，不改变时间和派单范围。</p>${btn('Apply','填入名称与指令')}`:
          '<p>还没有模板。可先在「新建任务」中保存常用指令。</p>';
        on('Apply',async()=>{
          const id=get('#scPick').value;
          templates.inert=true;
          trigger.disabled=true;
          f.inert=true;
          get('#scPreview').disabled=true;
          try{
            const item=await request('templates/'+encodeURIComponent(id));
            if(!valid(ticket))return;
            fields.namedItem('name').value=item.name;
            fields.prompt.value=item.prompt;
            templates.hidden=true;
            error.textContent='';
          }catch(e){
            if(valid(ticket))fail(e.status?e.message:'模板读取失败，原指令已保留。');
          }finally{
            if(valid(ticket)){
              templates.inert=f.inert=trigger.disabled=get('#scPreview').disabled=false;
              if(templates.hidden)fields.prompt.focus();
            }
          }
        });
      }catch(e){if(valid(ticket))fail(e.status?e.message:'无法读取个人模板，请稍后重试。');}
      finally{if(valid(ticket))trigger.disabled=false;}
    });
    f.onsubmit=async event=>{
      event.preventDefault();
      if(!valid(ticket) || f.inert || pending())return;
      const input={name:fields.namedItem('name').value.trim(),prompt:fields.prompt.value.trim(),agent:fields.agent.value,
        zone:fields.zone.value,time:fields.time.value,days:chosen(),limit:Number(fields.limit.value)};
      if(!employee){
        targetOptions(input.agent);
        if(!fields.agent.value)return fail('原目标已不可用，请重新选择设备范围与派单目标。');
        input.pin=fields.pin.value;
      }else if(!employeeAllowed(input.agent,byRole())){
        session.syncEmployee();
        return fail('请重新选择已获授权的岗位或智能体。');
      }
      input.byRole=byRole();
      if(!input.name || !input.prompt)return fail('请填写计划名称和任务指令。');
      if(!input.days.length)return fail('至少选择一天。');
      if(input.prompt.replaceAll('{{date}}','2000-01-01').length>16000)return fail('日期替换后指令超过 16000 个字符，请缩短。');
      const submit=get('#scPreview');
      submit.disabled=f.inert=true;
      error.textContent='';
      let slots;
      try{
        ({slots}=await request('schedules/preview',input));
        if(!slots?.length)throw Error();
      }catch(e){
        if(valid(ticket)){
          submit.disabled=f.inert=false;
          fail(e.status?e.message:'预览失败，未创建计划。请检查连接后重试。');
          if(employee && [403,409].includes(e.status))refresh(false);
        }
        return;
      }
      if(valid(ticket))preview(input,slots,false,copied,
        {...input,name:fields.namedItem('name').value,prompt:fields.prompt.value});
    };
  }
  function preview(s,slots,resume,copied=false,original=s){
    const remaining=s.limit-(s.used||0);
    const unresolved=resume?s.runs.filter(run=>run.status==='review'):[];
    const ticket=screen(resume?'复核并恢复':'确认定时计划','仅在确认后启用 · 预览不会派单',`
      <div class="scReview">
        <section>${overviewCard(s)}
          ${employee?'<p id="scAccess" class="epHint" role="status"></p>':
            `<p class="scTip">${esc(scopeNote(targets(s.byRole,s.pin).get(s.agent),s.byRole,s.pin))}</p>`}
          ${s.reason?`<p class="scWarning">${esc(s.reason)}</p>`:''}
          ${unresolved.length?`<div id="scUnresolved" class="scWarning">
            <strong>仍有 ${unresolved.length} 项任务结果不明，尚未结案</strong>
            <p>最近一次 · ${time(unresolved[0].dueAt,s.zone)} · ${esc(unresolved[0].jobId)}</p>
            <p>恢复只安排未来的派单。请先核对实际业务结果，旧任务仍需联系管理员另行核查。</p>
          </div>`:''}
          <h3>计划指令</h3><pre class="scReviewPrompt">${esc(s.prompt)}</pre>
          ${s.prompt.includes('{{date}}')?'<p>每次派单时，{{date}} 替换为所选时区的计划日期。</p>':''}
        </section>
        <section>${slotList(slots,s.zone)}
          <div class="scWarning"><strong>${pool.demo?'模拟派单，请勿使用真实业务信息':'将自动派发任务，可能产生模型费用'}</strong>
            <p>剩余 ${remaining} 次，跳过也计次。错过 10 分钟不补发，排队满 30 分钟未领会取消。失败或结果不明会暂停，需复核后恢复。</p>
          </div>
          <label class="tick scConsent"><input type="checkbox" id="scConsent" autocomplete="off">${pool.demo?'已核对时间和内容，确认用于模拟':'已核对指令、时间和权限，同意自动派单及相关费用'}</label>
        </section>
      </div>`,btn('Back',resume?'返回详情':'返回修改')+btn('Confirm',resume?'确认恢复':'确认启用','primary',true));
    if(!resume)edited=()=>true;
    const consent=get('#scConsent');
    const permitted=()=>!employee||employeeAllowed(s.agent,s.byRole);
    if(employee){
      session.syncEmployee=()=>{
        const allowed=permitted();
        update(get('#scAccess'),employeeHint(s.agent,s.byRole,true,!allowed));
        if(!allowed)consent.checked=false;
        consent.disabled=!allowed;
        get('#scConfirm').disabled=!consent.checked;
      };
      session.syncEmployee();
    }
    consent.onchange=()=>get('#scConfirm').disabled=!consent.checked||!permitted();
    on('Back',()=>resume?detail(s):composeSchedule(original,copied));
    on('Confirm',()=>{
      if(!valid(ticket) || !consent.checked || writing||!permitted())return;
      if(resume)mutate(s,'resume');
      else create(s,slots[0],copied,original);
    });
  }
  async function create(s,expectedNextAt,copied,original){
    if(!active() || writing || pending())return;
    if(s.pin && !registered().some(n=>n.id===s.pin)){
      composeSchedule(original,copied);
      return fail('原设备已移除，请重新选择设备范围。');
    }
    let id;
    try{
      id=crypto.randomUUID();
      sessionStorage.setItem(storage,id);
      updateScheduleEntry();
    }catch{return fail('创建计划需要 HTTPS 或本机回环地址，并启用浏览器会话存储。');}
    writing=true;
    const ticket=loading('正在创建，请勿重复操作…',false);
    let plan;
    try{
      plan=await request('schedules',{...s,expectedNextAt,confirm:true},id);
      if(!plan?.id || plan.owner!==owner)throw Error();
    }catch(e){
      if(!valid(ticket))return;
      writing=false;
      if([400,403,409,413,422,429].includes(e.status)){
        forget(id);
        composeSchedule(original,copied);
        fail(e.message);
        if(employee && [403,409].includes(e.status))refresh(false);
      }else lookup();
      return;
    }
    if(!valid(ticket))return;
    writing=false;
    forget(id);scope='mine';listPage=1;reviewOnly=false;
    detail(plan,'已启用，请留意下一次执行时间。');
  }

  // Even an interrupted first POST can commit. Only look up its exact receipt.
  async function lookup(){
    const id=pending();
    if(!id || !active() || writing)return;
    const ticket=loading('正在核对上次创建的回执…');
    let s;
    try{
      s=await request('schedules/receipt',undefined,id);
      if(!s?.id || s.owner!==owner)throw Error();
    }catch(e){
      if(!valid(ticket))return;
      screen('创建结果待确认','请勿重复创建',`<div class="scBox"><strong>请求号</strong><p>${esc(id)}</p></div>
        <p>查询回执不会重发。请检查网络、稍后查询，也可在列表核对同名计划。</p>
        ${e.status===404?`<div class="scWarning"><p>暂未查到创建记录，原请求可能仍在处理中。过早清除提醒并新建可能导致重复派单。</p>
          <label class="tick"><input type="checkbox" id="scAcknowledge">我已核对列表，了解重复派单风险</label>
          ${btn('Forget','清除提醒','',true)}</div>`:''}`,btn('List','查看列表')+btn('Receipt','查询回执','primary'));
      if(get('#scAcknowledge')){
        get('#scAcknowledge').onchange=e=>get('#scForget').disabled=!e.target.checked;
        on('Forget',()=>{forget(id);showList();});
      }
      fail(e.status?e.message:'网络中断，尚未确认是否已创建。');
      return;
    }
    if(!valid(ticket))return;
    forget(id);scope='mine';listPage=1;reviewOnly=false;
    detail(s,'已找回创建回执，未重复提交。');
  }
  if(initialId)readOne(initialId);
  else if(pending())lookup();
  else if(initialDraft&&employee&&page==='workbench')composeSchedule(initialDraft);
  else showList();
}
