'use strict';

// Keep the proposed scope, preview and consent in one foreground editor. The
// only value retained across a backgrounded write is its lookup ID in memory.
let appGrantSession=null;
function resetAppGrants(){
  const session=appGrantSession;
  appGrantSession=null;
  session?.dispose();
}
function initializeAppGrants(){
  document.addEventListener('visibilitychange',()=>appGrantSession?.visibility(document.hidden));
  window.addEventListener('pagehide',()=>appGrantSession?.visibility(true));
  window.addEventListener('pageshow',e=>{if(e.persisted)appGrantSession?.visibility(false);});
  window.addEventListener('storage',e=>{
    if(e.key===tokenKey||e.key===null)resetAppGrants();
  });
  editor.addEventListener('close',()=>{if(!editor.open)resetAppGrants();});
}

const grantKinds={add:'新增',remove:'删除',update:'修改'};
const grantLabels={description:'能力说明',nodes:'允许设备',agent:'派单目标',byRole:'派单方式',
  tag:'设备标签',skill:'所需技能',desktop:'独占桌面',approval:'审批方式',timeoutSec:'超时'};
function grantValue(c,key){
  switch(key){
    case 'agent':return (c.byRole?'岗位 · ':'智能体 · ')+c.agent;
    case 'nodes':return c.nodes.join('、');
    case 'desktop':return c.desktop?'需要':'不需要';
    case 'approval':return c.approval?'逐次审批':'自动排队';
    case 'timeoutSec':return c.timeoutSec+' 秒';
    default:return c[key]||'不限';
  }
}
function grantDiff({id,kind,before,after,fields}){
  const changing=kind==='update';
  const columns=changing?[...new Set(fields.map(k=>k==='byRole'?'agent':k))]:Object.keys(grantLabels).filter(k=>k!=='byRole');
  const change=key=>`<div class="agField">
      <span>${grantLabels[key]}</span>
      ${before?`<span class="agOld">${esc(grantValue(before,key))}</span>`:''}
      ${changing?icon('next'):''}
      ${after?`<strong>${esc(grantValue(after,key))}</strong>`:''}
    </div>`;
  return `<article class="agDiff" data-capability="${esc(id)}" data-kind="${esc(kind)}">
    <div class="agLine"><strong>${esc(id)}</strong><span class="agTag">${grantKinds[kind]}</span></div>
    ${columns.map(change).join('')}
  </article>`;
}
function grantRecord(row){
  const {impact,proposed,limits}=row;
  const quotas=[['dailyLimit','每日上限'],['maxActive','未完成上限']].filter(([key])=>limits[key]!==proposed[key]);
  return `<article class="agRecord" data-revision="${row.revision}">
    <div class="agLine"><strong>版本 ${row.revision} · ${esc(row.actor)}</strong><small>${esc(date(row.at))}</small></div>
    ${quotas.map(([key,label])=>`<div>${label}　${limits[key]} → ${proposed[key]}</div>`).join('')}
    ${row.changes.map(c=>`<div data-kind="${esc(c.kind)}"><span class="agTag">${grantKinds[c.kind]}</span>
      <strong>${esc(c.id)}</strong> ${c.fields.map(k=>esc(grantLabels[k]||k)).join('、')}</div>`).join('')}
    <p>已取消待审批 ${impact.pending} 项、排队 ${impact.queued} 项，保留执行中 ${impact.running} 项。</p>
    <small>变更编号　${esc(row.changeId)}</small>
  </article>`;
}

function openAppGrants(id,history=false){
  if(!pool||!isAdmin()||page!=='apps'||document.hidden||!appById(id))return;
  resetAppGrants();
  const owner=pool.user.id,endpointFor=action=>appEndpoint(id,'grants/'+action);
  let pending='',writing=false;
  const session=appGrantSession={visibility,dispose(){
    if(!$('#fields .agPage'))return;
    resetPreflight();
    $('#fields').replaceChildren();
    editHandler=null;
    editor.close();
  }};
  const active=element=>session===appGrantSession&&editor.open&&pool?.user.id===owner&&isAdmin()&&
    page==='apps'&&!document.hidden&&element?.isConnected;
  const control=(name,label)=>`<button type="button" id="ag${name}">${label}</button>`;
  function screen(title,key,html,submit,handler){
    edit(title,`<div class="agPage" id="ag${key}" tabindex="-1">${html}</div>`,submit,handler);
    const root=$('#ag'+key);
    root.focus({preventScroll:true});
    return root;
  }
  function visibility(hidden){
    if(!editor.open||!$('#fields .agPage'))return;
    if(hidden){
      resetPreflight();
      screen('授权页面已清除','Cleared','<p>页面离开前台，已清除授权表单和确认信息。</p>');
    }else if($('#agCleared')){
      if(pending)unknown();
      else if(history)records();
      else problem('页面离开过前台，请重新读取当前应用授权。');
    }
  }
  function problem(message){
    const root=screen('请重新核对授权','Conflict',`<strong>${esc(id)}</strong>
      <p role="alert">${esc(message)}</p>
      <p>重新读取会使用最新配置。修改后仍需预览并确认。</p>${control('Reload','读取最新授权')}`);
    $('#agReload').onclick=()=>{if(active(root))reload();};
  }
  async function reload(){
    const root=screen('读取应用授权','Loading','<p role="status">正在核对应用状态…</p>');
    try{
      const state=await request('state');
      if(!active(root))return;
      if(state.user?.id!==owner||state.user.role!=='admin')return signOut('登录身份或权限已改变，请重新登录。');
      draft(state.apps?.find(a=>a.id===id),undefined,state.now);
    }catch(error){
      if(active(root))problem(error.status?error.message:'未读取到最新配置，请检查与控制端的连接。');
    }
  }
  const identity=app=>`<div class="agIdentity">
    <span>${icon('plug')}</span><div><strong>${esc(app.name)}</strong><p>${esc(id)} · 授权版本 ${app.revision}</p></div>
    <small>${pool.demo?'模拟环境 · ':''}到期 ${esc(date(app.expiresAt))}</small>
  </div>`;
  const warning=`<div class="agNotice"><strong>原令牌持有者会立即获得新授权。</strong>
    应用 ID、令牌和到期时间保持不变。不同团队或外部平台请使用独立应用。</div>`;
  function draft(app,values=app,now=pool.now){
    if(!app||app.revokedAt||app.expiresAt<=now||!Number.isSafeInteger(app.revision))
      return screen('无法修改授权','Unavailable','<p>应用已失效或无法核对版本，请返回应用接入查看授权状态和变更记录。</p>');
    const root=screen('修改授权','Form',`${identity(app)}${warning}
      <div class="pair">
        ${numberControl('每日提交上限','dailyLimit',values.dailyLimit,100000)}
        ${numberControl('未完成任务上限','maxActive',values.maxActive,1000)}
      </div>
      <p>每日上限在 UTC 零点重置。未完成任务包括待审批、排队和执行中的请求。</p>
      <div id="grantEditor"></div>
      ${button('capAdd','',icon('add')+'添加一项能力')}
      <p>外部平台可见公开能力 ID 与说明，请勿填写敏感信息。独占桌面必须逐次审批。提交前可预检每项能力的派单条件。</p>`,
      '预览变更',async form=>{
        if(!active(root))return;
        const proposal={revision:app.revision,dailyLimit:Number(form.get('dailyLimit')),
          maxActive:Number(form.get('maxActive')),capabilities:checkedCapabilities(false)};
        root.inert=true;
        let preview;
        try{
          preview=await request(endpointFor('preview'),proposal);
        }catch(error){
          if(!active(root))return;
          if([403,404,409].includes(error.status))return problem(error.message);
          throw Error(error.status?error.message:'未收到授权预览。草稿已保留，请检查网络后重新预览。');
        }finally{root.inert=false;}
        if(!active(root))return;
        if(preview?.id!==id||preview.revision!==app.revision||
          preview.proposed?.dailyLimit!==proposal.dailyLimit||preview.proposed.maxActive!==proposal.maxActive||
          !Array.isArray(preview.changes)||!['pending','queued','running'].every(k=>Number.isSafeInteger(preview.impact?.[k])&&preview.impact[k]>=0))
          return problem('预览信息不完整。');
        if(preview.confirmation===null)throw Error('授权没有变化，请先修改能力或额度。');
        if(typeof preview.confirmation!=='string'||!preview.confirmation)return problem('无法核对本次授权变更。');
        review(app,proposal,preview);
      });
    for(const item of values.capabilities)addCap(item,true);
  }

  function review(app,proposal,data){
    const {limits,proposed,changes,impact,confirmation}=data;
    const direct=proposal.capabilities.filter(c=>!c.approval).map(c=>c.id);
    const switched=changes.filter(c=>c.before?.approval&&c.after?.approval===false).map(c=>c.id);
    const automatic=direct.filter(id=>!switched.includes(id));
    const outstanding=limits.active-impact.pending-impact.queued;
    const blocked=[
      limits.today>=proposed.dailyLimit&&'今日已提交 '+limits.today+' 项，额度在 UTC 零点重置。',
      outstanding>=proposed.maxActive&&'预计仍有 '+outstanding+' 项未完成，需等待任务结束或调高上限。'
    ].filter(Boolean);
    const group=(key,label,action)=>`<div data-impact="${key}"><span>${label}</span><b>${impact[key]}</b><small>${action}</small></div>`;
    const quota=(key,label,used)=>`<div><span>${label} · 当前 ${limits[used]}</span>
      <strong>${limits[key]}${limits[key]===proposed[key]?'（不变）':' → '+proposed[key]}</strong></div>`;
    const root=screen('核对授权变更','Review',`<div class="agTop">${identity(app)}${warning}</div>
      <div class="agLine"><h3>任务影响</h3><small>仅统计修改或删除的能力</small></div>
      <div id="agImpact">${group('pending','待审批','将取消')}${group('queued','排队中','将取消')}${group('running','执行中','继续执行')}</div>
      <p>修改说明或超时也会取消该能力的待审批与排队任务。只调整额度会保留已有任务。</p>
      <div class="agRules"><div class="agQuotas">${quota('dailyLimit','每日上限（UTC）','today')}${quota('maxActive','未完成上限','active')}</div>
        <div id="agApproval" data-direct="${direct.length>0}"><strong>变更后 · ${direct.length} 项自动排队，${proposal.capabilities.length-direct.length} 项逐次审批</strong>
          ${switched.length?`<p id="agSwitched"><strong>${esc(switched.join('、'))} 从逐次审批改为自动排队。</strong></p>`:''}
          ${automatic.length?`<p>${esc(automatic.join('、'))} 无需逐次审批，请核对智能体权限。</p>`:''}
          ${direct.length?'':'<p>所有能力均需管理员逐次审批。</p>'}
        </div>
      </div>
      ${blocked.length?`<p id="agBlocked" role="alert"><strong>按当前用量，保存后将阻止新提交。</strong>${esc(blocked.join(''))}</p>`:''}
      <div class="agLine"><h3>能力变化 · ${changes.length} 项</h3>${control('Back','返回修改')}</div>
      ${changes.length?`<div class="agChanges">${changes.map(grantDiff).join('')}</div>`:''}
      <label>输入完整应用 ID 确认 · ${esc(id)}
        <input id="agId" name="confirmId" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false"
          placeholder="区分大小写" required></label>
      <label class="tick"><input id="agConsent" type="checkbox" required>我已核对原令牌的权限变化及任务取消影响</label>`,
      '确认修改授权',async form=>{
        if(!active(root)||writing||pending||form.get('confirmId')!==id||!consent.checked)
          throw Error('请核对完整应用 ID 和授权影响。');
        const changeId=crypto.randomUUID();
        pending=changeId;
        root.inert=writing=true;
        try{
          const saved=await request(endpointFor('apply'),{...proposal,confirmation,confirmId:id,confirm:true,changeId});
          if(!active(root))return;
          if(saved?.id!==id||saved.changeId!==changeId||saved.revision!==proposal.revision+1)return unknown();
          pending='';
          return '应用授权已更新 · 版本 '+saved.revision;
        }catch(error){
          if(!active(root))return;
          if(![400,403,404,409].includes(error.status))return unknown();
          pending='';
          problem(error.message);
        }finally{
          writing=false;
          if(session===appGrantSession&&$('#agCheck'))$('#agCheck').disabled=false;
        }
      });
    const input=$('#agId'),consent=$('#agConsent'),save=$('#save');
    save.disabled=true;
    input.oninput=consent.onchange=()=>{save.disabled=input.value!==id||!consent.checked;};
    $('#agBack').onclick=()=>{if(active(root)&&!writing)draft(app,proposal);};
  }

  function unknown(){
    const root=screen('授权变更结果待核对','Conflict',`<strong>${esc(id)}</strong>
      <p role="alert">未收到确认，变更可能已经生效。请查询本次变更记录，不会自动重复提交。</p>
      <small>变更编号　${esc(pending)}</small>${control('Check','查询本次变更')}`);
    $('#agCheck').disabled=writing;
    $('#agCheck').onclick=()=>{if(active(root)&&pending&&!writing)records(1,pending);};
  }
  function result(data,changeId){
    const row=data.items.find(r=>r.changeId===changeId);
    if(row){
      pending='';
      screen('本次变更已生效','Result',`<strong>${esc(id)} · 当前版本 ${data.revision}</strong>
        <p>已查到本次提交的变更记录，请以最新授权为准。</p>${grantRecord(row)}`);
      void refresh(false);
      return;
    }
    const root=screen('暂未查到本次变更','Result',`<strong>${esc(id)} · 当前版本 ${data.revision}</strong>
      <p>请求可能仍在处理中。请稍后再次查询，避免重复提交。</p>
      <small>变更编号　${esc(changeId)}</small>${control('Check','再次查询')}`);
    $('#agCheck').onclick=()=>{if(active(root))records(1,changeId);};
  }
  async function records(pageNo=1,changeId=''){
    const root=screen('授权变更记录','Loading','<p role="status">正在读取变更记录…</p>');
    const query=new URLSearchParams(changeId?{changeId}:{page:pageNo});
    try{
      const data=await request(endpointFor('history?'+query));
      if(!active(root))return;
      if(data?.id!==id||!Array.isArray(data.items)||data.page!==pageNo)throw Error();
      if(changeId)return result(data,changeId);
      const pages=Math.max(1,Math.ceil(data.total/20));
      const panel=screen('授权变更记录','History',`<div class="agLine"><strong>${esc(id)} · 当前版本 ${data.revision}</strong>
        <small>共 ${data.total} 次变更</small></div>
        ${data.items.map(grantRecord).join('')||'<p>尚未修改过授权。</p>'}
        <div class="agLine">${control('Prev','上一页')}<span>${pageNo} / ${pages}</span>${control('Next','下一页')}</div>`);
      const prev=$('#agPrev'),next=$('#agNext');
      prev.disabled=pageNo<=1;
      next.disabled=pageNo>=pages;
      prev.onclick=()=>{if(active(panel))records(pageNo-1);};
      next.onclick=()=>{if(active(panel))records(pageNo+1);};
    }catch(error){
      if(!active(root))return;
      const panel=screen('读取记录失败','Conflict',`<p role="alert">${error.status?esc(error.message):'请检查控制端连接后重试。'}</p>
        ${changeId?`<small>变更编号　${esc(changeId)}</small>`:''}${control('Retry','重新读取记录')}`);
      $('#agRetry').onclick=()=>{if(active(panel))records(pageNo,changeId);};
    }
  }
  if(history)records();
  else draft(appById(id));
}
