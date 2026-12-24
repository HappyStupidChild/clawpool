'use strict';

// Department and position names are for display only. The controller matches
// the exact target ID on the explicitly selected Macs, across departments.
function grantDirectory(){
  const departments=new Map(pool.organization?.departments.map(d=>[d.id,d.name]));
  const positions=new Map(pool.organization?.positions.map(p=>[p.department+'/'+p.id,p.name]));
  return {
    department:n=>n.department?agentWithId(departments.get(n.department),n.department):'未设置部门',
    position:(n,id)=>agentWithId(positions.get((n.department||'')+'/'+id),id)
  };
}
function grantTargets(nodes,byRole){
  const targets=new Map(),directory=grantDirectory();
  for(const n of nodes){
    for(const id of n.agents){
      const agent=machineAgent(n,id);
      for(const key of byRole?(agent?.policy?.roles||[]):[id]){
        if(!targets.has(key))targets.set(key,{names:new Set(),hosts:new Set()});
        const row=targets.get(key);
        row.names.add(byRole?directory.position(n,key):agentWithId(agent?.name,key));
        row.hosts.add(n.id);
      }
    }
  }
  return targets;
}

// Keep editable IDs for existing routes (including temporarily missing targets).
// The adjacent native chooser works on touch devices without datalist support.
function grantChoice(serial,key,title,initial,max,required=false){
  const id='agChoice'+serial+key;
  return `<div class="agChoice">
    <label for="${id}">${title}</label>
    <div><input id="${id}" name="${key}" list="${id}List" maxlength="${max}" value="${esc(initial)}"
      autocomplete="off" autocapitalize="none" spellcheck="false" autocorrect="off"
      ${required?'required placeholder="选择或输入 ID"':'placeholder="可选，不限"'}>
      <select data-choose="${key}" aria-label="从已识别项选择${title}"></select></div>
    <datalist data-suggestions="${key}" id="${id}List"></datalist>
  </div>`;
}
function grantOptions(box,key,values,labels){
  const input=capField(box,key),select=box.querySelector('[data-choose='+key+']');
  const html=labels?values.map(v=>option(v,labels(v))).join(''):selectItems(values);
  update(box.querySelector('[data-suggestions='+key+']'),html);
  const clear=!input.required&&input.value;
  update(select,`<option disabled selected value="">${values.length?'选择':'暂无'}</option>`+
    (clear?option('','不限（清空）'):'')+html);
  select.disabled=!values.length&&!clear;
}

// Filter only the presentation, never the authorization. A filter change must
// neither silently deselect a hidden device nor include a new one in a draft.
function grantNodeFilter(box){
  const search=box.querySelector('[data-mac-search]'),toggle=box.querySelector('[data-mac-checked]');
  const count=box.querySelector('[data-mac-count]'),picks=box.querySelector('.picks');
  const inputs=[...picks.querySelectorAll('[name=node]')];
  let selectedOnly=false;
  function filter(){
    const words=search.value.trim().toLowerCase().split(/\s+/);
    const selected=inputs.filter(input=>input.checked).length;
    let hidden=0,visible=0;
    for(const input of inputs){
      const row=input.closest('label');
      row.hidden=!row.classList.contains('agMissing')&&
        ((selectedOnly&&!input.checked)||!words.every(word=>row.dataset.search.includes(word)));
      if(row.hidden&&input.checked)hidden++;
      if(!row.hidden)visible++;
      input.disabled=!input.checked&&selected>=256;
    }
    count.textContent='已选 '+selected+' 台'+(hidden?'，其中 '+hidden+' 台在筛选外，仍会授权':'')+
      (selected>=256?' · 最多选择 256 台':'');
    count.classList.toggle('attention',hidden>0||selected>=256);
    box.querySelector('[data-mac-none]').hidden=visible>0;
    toggle.setAttribute('aria-pressed',String(selectedOnly));
  }
  search.oninput=filter;
  search.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)e.preventDefault();};
  toggle.onclick=()=>{selectedOnly=!selectedOnly;filter();};
  box.querySelector('[data-mac-clear]').onclick=()=>{
    search.value='';selectedOnly=false;filter();search.focus();
  };
  picks.oninput=e=>{
    if(e.target.name!=='node')return;
    filter();
    if(e.target.closest('label').hidden)toggle.focus();
  };
  filter();
}

function grantRouteIssue(c){
  if(!c.nodes.length||c.nodes.length>256)return ['node','请勾选 1 至 256 台设备'];
  if(c.nodes.some(id=>!findNode(id)))return ['node','有设备已不在列表，请核对并取消勾选或重新读取设备清单'];
  if(!boundAppId(c.agent)||invalidHistoryInput(c.agent))
    return ['routeTarget','请选择或输入有效的'+(c.byRole?'岗位':'智能体')+' ID'];
  if(c.tag&&(!portalId.test(c.tag)||aoSecret.test(c.tag)||invalidHistoryInput(c.tag)))
    return ['tag','设备标签应以英文字母或数字开头，只能包含英文字母、数字、下划线和短横线'];
  if(c.skill&&(!validSkillName(c.skill)||aoSecret.test(c.skill)||invalidHistoryInput(c.skill)))
    return ['skill','请核对技能名称，支持中文、英文字母、数字、点、下划线和短横线，不支持连续的点'];
}

function grantCoverage(box,cap,targets,candidates){
  const list=box.querySelector('[data-mac-matches]'),warning=box.querySelector('[data-mac-scope]');
  const matching=candidates.filter(a=>!cap.skill||a.skills.includes(cap.skill));
  const grouped=new Map(),directory=grantDirectory();
  for(const {node,id} of matching){
    if(!grouped.has(node.id))grouped.set(node.id,[]);
    grouped.get(node.id).push(id);
  }
  const different=targets.get(cap.agent)?.names.size>1;
  const partial=grouped.size<cap.nodes.length;
  const issue=grantRouteIssue(cap);
  const note=box.querySelector('[data-readiness]');
  const online=matching.filter(a=>nodeStatus(a.node)==='online').length;
  const noRole=cap.byRole&&cap.nodes.length&&!targets.size;
  note.textContent=issue?.[0]==='routeTarget'&&noRole&&!cap.agent?
    '所选设备暂无已分配岗位，请先在「智能体与技能」中设置岗位。':
    issue?issue[1]+'。':!matching.length?'暂无匹配，请核对目标、设备标签和技能状态。':
      `匹配 ${grouped.size} 台 Mac、${matching.length} 个智能体，其中 ${online} 个位于在线且就绪的设备。剩余并发和桌面占用请看预检。`;
  note.classList.toggle('attention',!!issue||!online);
  box.querySelector('[data-action=capPreflight]').disabled=!!issue;
  warning.hidden=!!issue||(!partial&&!different&&!(cap.byRole&&cap.nodes.length>1));
  warning.textContent=(different?'同一 ID 在各设备上对应不同名称，请逐台核对。':'')+
    (cap.byRole&&cap.nodes.length>1?'岗位按 ID 匹配，可能跨部门派单。':'')+
    (partial?'暂未匹配的设备也在授权范围内，条件满足后可参与派单。':'');
  list.hidden=!!issue;
  if(issue)return;
  list.querySelector('summary').textContent='逐台核对 · '+cap.nodes.length+' 台已选'+(partial?'，'+(cap.nodes.length-grouped.size)+' 台暂无匹配':'');
  list.querySelector('ul').innerHTML=cap.nodes.map(id=>{
    const n=findNode(id),ids=grouped.get(id);
    const reason=n.setupPending?'待设置接单范围':cap.tag&&!n.tags.includes(cap.tag)?'设备标签不匹配':
      !targets.get(cap.agent)?.hosts.has(id)?'没有参与接单的目标':'目标技能不可用或尚未核实';
    const agents=ids?(cap.byRole?directory.position(n,cap.agent)+' · ':'')+nodeAgentList(n,ids):reason;
    return `<li><b>${esc(agentWithId(n.name,n.id))}</b><small>${esc(directory.department(n))} · ${nodeStates[nodeStatus(n)]}</small>
      <span class="${ids?'':'attention'}">${esc(agents)}</span></li>`;
  }).join('');
}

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
    <span>${icon('plug')}</span><div><strong>${esc(app.name)}</strong><p>${esc(id)} · 授权版本 ${app.revision}</p>
      <p>${esc(appLabels(app).join(' · '))}</p></div>
    <small>${pool.demo?'模拟环境 · ':''}到期 ${esc(date(app.expiresAt))}</small>
  </div>`;
  const warning=paused=>`<div class="agNotice"><strong>原令牌持有者会立即获得新授权。</strong>
    ${paused?'新单已暂停。修改授权不会恢复新单，恢复后将按新规则派单。':''}
    应用 ID、令牌和到期时间保持不变。不同团队或外部平台请使用独立应用。</div>`;
  function draft(app,values=app,now=pool.now){
    if(!app||app.revokedAt||app.expiresAt<=now||!Number.isSafeInteger(app.revision))
      return screen('无法修改授权','Unavailable','<p>应用已失效或无法核对版本，请返回应用接入查看授权状态和变更记录。</p>');
    const root=screen('修改授权','Form',`${identity(app)}${warning(app.submissionsPaused)}
      <div class="pair">
        ${numberControl('每日提交上限','dailyLimit',values.dailyLimit,100000)}
        ${numberControl('未完成任务上限','maxActive',values.maxActive,1000)}
      </div>
      <p>每日上限在 UTC 零点重置。未完成任务包括待审批、排队和执行中的请求。</p>
      <div id="grantEditor"></div>
      <div class="agLine"><small data-cap-count role="status"></small>${button('capAdd','',icon('add')+'添加一项能力')}</div>
      <p>外部平台可见公开能力 ID 与说明，请勿填写敏感信息。独占桌面必须逐次审批。提交前可预检每项能力的派单条件。</p>`,
      '预览变更',async form=>{
        if(!active(root))return;
        const proposal={revision:app.revision,dailyLimit:Number(form.get('dailyLimit')),
          maxActive:Number(form.get('maxActive')),capabilities:checkedCapabilities(false,app.capabilities)};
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
        if(preview?.id===id&&(preview.tokenVersion!==app.tokenVersion||preview.settingsVersion!==app.settingsVersion))
          return problem('编辑期间应用资料、新单开关或令牌已经变化。请重新读取后核对。');
        if(preview?.id!==id||preview.revision!==app.revision||
          ![undefined,true,false].includes(preview.submissionsPaused)||
          preview.proposed?.dailyLimit!==proposal.dailyLimit||preview.proposed.maxActive!==proposal.maxActive||
          !Array.isArray(preview.changes)||!['pending','queued','running'].every(k=>Number.isSafeInteger(preview.impact?.[k])&&preview.impact[k]>=0))
          return problem('预览信息不完整。');
        if(preview.confirmation===null)throw Error('授权没有变化，请先修改能力或额度。');
        if(typeof preview.confirmation!=='string'||!preview.confirmation)return problem('无法核对本次授权变更。');
        review({...app,submissionsPaused:!!preview.submissionsPaused},proposal,preview);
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
    const root=screen('核对授权变更','Review',`<div class="agTop">${identity(app)}${warning(app.submissionsPaused)}</div>
      <div class="agLine"><h3>任务影响</h3><small>仅统计修改或删除的能力</small></div>
      <div id="agImpact">${group('pending','待审批','将取消')}${group('queued','排队中','将取消')}${group('running','执行中','继续执行')}</div>
      <p>修改说明或超时也会取消该能力的待审批与排队任务。只调整额度会保留已有任务。</p>
      <div class="agRules"><div class="agQuotas">${quota('dailyLimit','每日上限（UTC）','today')}${quota('maxActive','未完成上限','active')}</div>
        ${app.capabilities.some(c=>c.form)?'<p class="notice">该应用已发布业务表单。授权或额度修改后，原表单将停止接收新请求。请进入「API 管理」逐项复核并重新发布。</p>':''}
        <div id="agApproval" data-direct="${direct.length>0}"><strong>${app.submissionsPaused?'恢复新单后':'变更后'} · ${direct.length} 项自动排队，${proposal.capabilities.length-direct.length} 项逐次审批</strong>
          ${switched.length?`<p id="agSwitched"><strong>${esc(switched.join('、'))} 从逐次审批改为自动排队。</strong></p>`:''}
          ${automatic.length?`<p>${esc(automatic.join('、'))} 无需逐次审批，请核对智能体权限。</p>`:''}
          ${direct.length?'':'<p>所有能力均需管理员逐次审批。</p>'}
        </div>
      </div>
      ${blocked.length?`<p id="agBlocked" role="alert"><strong>按当前用量，${app.submissionsPaused?'恢复新单后仍会':'保存后将'}阻止新提交。</strong>${esc(blocked.join(''))}</p>`:''}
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
