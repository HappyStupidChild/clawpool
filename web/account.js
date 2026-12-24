'use strict';

function canManageAccount(user){
  return !!(pool?.user && !pool.demo && isAdmin() && user &&
    user.id.toLowerCase()!=='admin' && user.id.toLowerCase()!==pool.user.id.toLowerCase() &&
    (user.role!=='admin'||pool.user.id==='admin'));
}

// A request started before a tab switch must never reveal its result on return.
// This counter and the owner ID are enough to invalidate a pending reveal.
let personalTokenEpoch=0;
function personalTokenTicket(){
  return {epoch:personalTokenEpoch,owner:pool.user.id,visible:!document.hidden};
}
function personalTokenCleared(){
  info('令牌显示已清除',`<div id="accountCleared" class="accountMessage">
    <p>页面离开前台后，令牌不再显示。已签发的令牌仍然有效。</p>
    <p>如果尚未保存，请回到「用户权限」核对账号，选择「换发令牌」。</p></div>`);
}
function clearPersonalToken(notice=false){
  personalTokenEpoch++;
  const app=document.getElementById('appSecret');
  if(app){
    app.replaceChildren();
    if(notice&&editor.open)info('应用令牌显示已清除',
      '<p>离开页面后不再显示令牌。已签发的令牌仍然有效。如未保存，请在应用详情核对令牌版本后轮换。</p>');
  }
  const box=document.getElementById('accountSecret');
  if(!box)return;
  box.querySelector('.secret')?.replaceChildren();
  box.replaceChildren();
  if(notice && editor.open)personalTokenCleared();
}
function initializeAccountPrivacy(){
  document.addEventListener('visibilitychange',()=>{if(document.hidden)clearPersonalToken(true);});
  window.addEventListener('pagehide',()=>clearPersonalToken(true));
  window.addEventListener('storage',event=>{
    if(event.key===tokenKey||event.key===null)clearPersonalToken(true);
  });
  // Allow immediate dismissal even while the post-write dashboard refresh is pending.
  const dismiss=event=>{
    if(!document.getElementById('accountSecret')&&!document.getElementById('appSecret'))return;
    event.preventDefault();
    event.stopImmediatePropagation();
    clearPersonalToken();
    editor.close();
  };
  editor.addEventListener('cancel',dismiss);
  editor.addEventListener('click',e=>{
    if(e.target.closest('button[data-action="close"]'))dismiss(e);
  });
  editor.addEventListener('close',()=>{if(!editor.open)clearPersonalToken();});
}
function showPersonalToken(id,result,ticket,rotated,replaced=''){
  if(!editor.open||!pool||!isAdmin()||pool.demo||page!=='users'||pool.user.id!==ticket.owner)return;
  if(!ticket.visible||document.hidden||ticket.epoch!==personalTokenEpoch)return personalTokenCleared();
  if(typeof result?.token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(result.token))throw Error('令牌结果待核对');
  info(replaced?'已完成转岗':rotated?'令牌已换发':'已添加用户',`<div id="accountSecret" class="accountMessage">
    <div class="accountDone">${icon('check')}<strong>${esc(id)}</strong></div>
    ${replaced?'<p>原账号 '+esc(replaced)+' 已永久停用，原令牌已失效。</p>':''}
    <p>${rotated?'原令牌已失效。请通知用户用新令牌重新登录。':'请将访问令牌通过安全渠道交给本人。'}</p>
    <div class="accountKey"><strong>个人访问令牌</strong><span>仅显示一次</span></div>
    <pre class="secret" tabindex="0" aria-label="个人访问令牌"></pre>
    <p>请立即保存到密码管理器。关闭窗口、离开页面或切到后台会清除显示内容。</p></div>`);
  // Never put the value in generated HTML, an attribute, a URL or web storage.
  $('#accountSecret .secret').textContent=result.token;
}

function accountImpacts(impact,rotating){
  const items=[
    ['queued','排队任务','撤回'],['running','运行任务','可继续完成'],
    ['plans','定时计划','归档'],['workflows','未完成流程','取消后续步骤'],
    ['operations','待执行运维','撤回'],['runningOperations','在途运维','可继续完成'],
    ['files','资料','保留归属'],['templates','个人模板','保留归属']
  ];
  if(impact?.reminders!==undefined)items.push(['reminders','个人提醒','删除']);
  if(impact?.market!==undefined)items.push(['market','在架应用与进行中的申请','下架或停止']);
  if(impact?.automations!==undefined)items.push(['automations','自动化规则','归档']);
  if(impact?.drafts!==undefined)items.push(['drafts','个人草稿','清除']);
  if(items.some(([key])=>!Number.isSafeInteger(impact?.[key])||impact[key]<0))throw Error('工作统计不完整');
  return items.map(([key,label,outcome])=>`
    <div data-impact="${key}"><span>${label}</span><strong>${impact[key]}</strong>
    <small>${rotating?'保留':outcome}</small></div>`).join('');
}

async function openAccount(id,mode){
  if(!pool||page!=='users'||!canManageAccount(pool.users.find(u=>u.id===id)))return;
  const owner=pool.user.id;
  const active=root=>root.isConnected && editor.open && page==='users' &&
    pool?.user?.id===owner && !pool.demo && isAdmin();
  const rotating=mode==='rotate';
  const title=rotating?'换发个人令牌':'停用用户';
  const actionName=rotating?'换发':'停用';

  function problem(error,previous){
    const missing=error.status===404||error.status===403;
    const uncertain=previous&&(!error.status||error.status>=500);
    const heading=missing?'账号已不可管理':uncertain?actionName+'结果待核对':
      previous?'请重新核对':'暂时无法读取账号';
    const message=missing?'该账号已停用或当前管理员无权管理。请关闭窗口，刷新用户列表。':
      uncertain?'未收到操作确认，结果可能已生效。请手动读取最新状态，不会自动重试。':
      previous?'本次未提交成功。请重新读取账号及受影响的工作，再核对用户 ID。':
      '请检查网络连接，手动读取最新状态。本次未提交任何变更。';
    info(heading,`<div id="accountConflict" class="accountMessage">
      <strong>${esc(id)}${previous?' · 操作前版本 '+previous.version:''}</strong>
      <p role="alert">${message}</p>
      ${uncertain&&rotating?'<p>若版本已更新且未保存令牌，请与其他管理员核对后再决定是否换发。</p>':''}
      ${missing?'':'<button type="button" id="accountReload">'+icon('refresh')+'读取最新状态</button>'}
    </div>`);
    const reload=$('#accountReload');
    if(reload)reload.onclick=()=>{if(active(reload))load();};
  }

  async function load(){
    info(title,`<p id="accountLoading" role="status">正在核对 ${esc(id)} 的账号与工作…</p>`);
    const loading=$('#accountLoading');
    try{
      const data=await request(endpoint('users',id,'lifecycle'));
      if(!active(loading))return;
      if(data.id!==id||!canManageAccount(data)||!Object.hasOwn(roles,data.role)||
        !Number.isSafeInteger(data.version)||data.version<=0||
        (data.issuedAt!==null && (!Number.isSafeInteger(data.issuedAt)||data.issuedAt<0||Number.isNaN(new Date(data.issuedAt).getTime())))||
        typeof data.confirmation!=='string'||!data.confirmation)throw Error('账号数据不完整');
      review(data);
    }catch(e){
      if(active(loading))problem(e);
    }
  }

  function review(account){
    const {role,department,issuedAt,version,impact,confirmation}=account;
    const cells=accountImpacts(impact,rotating);
    edit(title,`<div id="accountReview" class="${rotating?'accountRotate':'accountRevoke'}">
      <div class="memberAccount memberIdentity">
        <span aria-hidden="true">${esc(id[0].toUpperCase())}</span>
        <div><strong>${esc(id)}</strong><p>${esc(roles[role])}${department?' · '+esc(department):''}</p></div>
        <small>令牌版本 ${version}</small>
      </div>
      <p class="accountTime">${icon('clock')}${issuedAt===null?'早期账号，时间未记录':'最近签发　'+esc(date(issuedAt))}</p>
      <div class="accountNotice"><strong>${rotating?'原令牌将立即失效':'永久停用，无法恢复'}</strong>
        <p>${rotating?'用户需用新令牌重新登录。现有工作、权限和历史记录保留。新令牌只显示一次。':
        '用户将立即失去访问权限，该 ID 无法再次使用。历史记录保留。'}</p>
      </div>
      <h3>${rotating?'保留的工作与资料':'停用影响'}</h3>
      <div class="accountImpact">${cells}</div>
      <p>任务含工作流步骤，计划含所有未归档计划，待执行运维含待审批和排队中的操作。</p>
      <label>输入用户 ID 确认${actionName}
        <input name="confirmId" required maxlength="64" autocapitalize="none" spellcheck="false"
          autocomplete="off" autocorrect="off" placeholder="${esc(id)}" aria-describedby="accountCheck">
      </label>
      <p id="accountCheck" role="status">请按上方 ID 的大小写准确输入。</p>
    </div>`,rotating?'确认换发':'永久停用',async form=>{
      if(!active(root)||!canManageAccount(account)||form.get('confirmId')!==id)throw Error('请核对用户 ID。');
      const ticket=personalTokenTicket();
      root.inert=true;
      try{
        const body=rotating?{version,confirmId:id}:{version,confirmId:id,confirmation};
        const result=await request(endpoint('users',id,mode),body);
        if(!active(root))return;
        if(rotating)showPersonalToken(id,result,ticket,true);
        else if(result.ok===true)return '已停用 '+id;
        else throw Error('停用结果待核对');
      }catch(e){
        if(active(root))problem(e,account);
      }
    });
    const root=$('#accountReview'),input=editForm.elements.confirmId,save=$('#save'),check=$('#accountCheck');
    save.disabled=true;
    input.oninput=()=>{
      const ok=input.value===id;
      save.disabled=!ok;
      check.textContent=ok?'用户 ID 已核对。':'请按上方 ID 的大小写准确输入。';
      check.classList.toggle('accountMatch',ok);
    };
  }
  await load();
}
