
'use strict';

const agentRoute = (n,id)=>`#nodes/${encodeURIComponent(n.id)}/agents/${encodeURIComponent(id)}`;
const agentChoice = () => location.hash.split('/')[3] || '';
const machineAgent = (n,id)=>n?.machine?.agents?.find(a=>a.id===id);
const scopedSkills = (n,id)=>machineAgent(n,id)?.skills;
const skillReady = skill=>skill.enabled===true && skill.eligible===true;
const listReadySkills = (n,id)=>(scopedSkills(n,id) || []).filter(skillReady).map(s=>s.name);

function deviceSkills(n,a) {
  const all = a.skills;
  const active = (all||[]).filter(skillReady);
  const global = n.machine?.skills || [];
  const scoped = all ? all.map(skill=>{
    const status = skill.eligible === null || skill.eligible === undefined ? '未验证' :
      skill.eligible ? '可用' : skill.enabled ? '依赖、授权或全局开关未满足' : '未授权';
    return `<div class="capability">
      <strong>${esc(skill.name)}</strong>
      <span>${skill.enabled?'已允许':'未允许'}${skill.editable===true?'':' · 只读'}</span><span class="${skillReady(skill)?'readyText':''}">${status}</span>
    </div>`;
  }).join('') : '';
  return `<section class="panel inset">
    <div class="tools"><h2>智能体技能</h2>
      ${canOpen('skillMarket')?'<a href="#skillMarket">技能市场 ↗</a>':''}
      ${canOperate() && all?.some(s=>s.editable===true) ? button('editSkills',a.id,'设置技能范围') : ''}</div>
    ${all===null || all===undefined ?
      '<p>未获取该智能体的技能清单，暂不按技能派单。请刷新设备信息。</p>' :
      `<p>共 ${all.length} 项，已允许 ${all.filter(s=>s.enabled).length} 项，当前可用 ${active.length} 项。</p>
      ${all.length ? `<div class="skillGrid" data-scroll-key="skills:${esc(a.id)}">
        <div class="capability"><span>技能</span><span>智能体授权</span><span>有效状态</span></div>${scoped}</div>` : ''}`}
  </section>
  <section class="panel inset">
    <h2>本机全局技能</h2>
    <p>这里的启停操作会影响同一台 Mac 上的其他智能体。</p>
    <div data-scroll-key="host-skills" class="skillGrid">
    ${global.map(s=>`<div class="entry"><div>${esc(s.name)}<p>${s.enabled?'已启用':'已停用'} · ${s.eligible===true?'可用':s.eligible===false?'依赖或授权不满足':'未验证'}</p></div>
      ${toolsFor(n,s.enabled?'skill.disable':'skill.enable',s.enabled?'全局停用':'全局启用',s.name)}</div>`).join('') ||
      '<p>节点尚未上报全局技能清单。</p>'}
    </div>
  </section>`;
}
function skillScopeEditor(n,a) {
  if (operationUnconfirmed()) return;
  if (!Array.isArray(a?.skills) || !a.skills.length) return info('无法配置技能','<p>请刷新设备清单后重试。</p>');
  const baseline = a.skills.filter(s=>s.enabled).map(s=>s.name);
  edit('设置技能范围',`<p>${esc(n.id)} 上的智能体 <strong>${esc(nodeAgentText(n,a.id))}</strong> 将使用完整的勾选清单。此操作不改变其他智能体或本机全局开关。</p>
    <div class="pair" id="skillScopeFilters">
      <label>查找技能<input id="skillScopeQuery" type="search" autocomplete="off" spellcheck="false" autocapitalize="none" placeholder="输入技能名称"></label>
      <label>筛选范围<select id="skillScopeMode">
        <option value="">全部技能</option><option value="chosen">已勾选</option><option value="editable">可调整</option>
        <option value="locked">只读</option><option value="unready">已允许但暂不可用</option><option value="changed">本次更改</option>
      </select></label>
    </div>
    <div id="skillScopeReview"><small id="skillScopeCount" role="status"></small>
      <button id="skillScopeReset" type="button" class="simple">撤销更改</button></div>
    <fieldset class="picks skillPicks"><legend>允许使用的技能</legend>
      ${a.skills.map(s=>`<label class="tick"><input name="skill" type="checkbox" value="${esc(s.name)}" ${s.enabled?'checked':''} ${s.editable===true?'':'disabled'}>${esc(s.name)}${s.editable===true?'':' · 只读'}</label>`).join('')}
    </fieldset>
    <p>筛选仅改变显示，保存时会一并提交隐藏项的更改。只读项保留原有设置。可用性还取决于依赖和全局开关。</p>`,
    isAdmin()?'提交修改':'申请审批',async d=>{
      const picked = new Set(d.getAll('skill'));
      const skills = a.skills.filter(s=>s.editable===true ? picked.has(s.name) : s.enabled).map(s=>s.name);
      if (skills.length>256) throw Error('单个智能体最多提交 256 项技能');
      const included = skills.filter(s=>!baseline.includes(s)), removed = baseline.filter(s=>!skills.includes(s));
      if (!included.length && !removed.length) throw Error('技能范围没有变化');
      const current = scopedSkills(findNode(n.id),a.id);
      if (!current || JSON.stringify(current)!==JSON.stringify(a.skills)) throw Error('技能清单已更新，请关闭并重新打开设置');
      const summary = [`确认覆盖 ${n.id} 上 ${nodeAgentText(n,a.id)} 的技能范围？`, `修改后允许 ${skills.length} 项技能。`];
      if (included.length) summary.push('新增 '+included.join('、'));
      if (removed.length) summary.push('移除 '+removed.join('、'));
      if (!confirm(summary.join('\n'))) return false;
      const result = await submitOperation({nodes:[n.id],kind:'agent.skills',args:{agent:a.id,skills}});
      if (!result) return;
      location.hash = `nodes/${n.id}/commands`;
      return result.status==='pending'?'已提交申请，等待审批':'技能变更已加入运维队列';
    });
  const query=$('#skillScopeQuery'),mode=$('#skillScopeMode'),reset=$('#skillScopeReset');
  const boxes=[...editForm.querySelectorAll('.skillPicks [name=skill]')];
  function filter(){
    const term=query.value.trim().toLowerCase();
    let visible=0,total=0,added=0,removed=0;
    boxes.forEach((box,i)=>{
      const s=a.skills[i],changed=box.checked!==!!s.enabled;
      if(box.checked)total++;
      if(changed){if(box.checked)added++;else removed++;}
      const matches={'':true,chosen:box.checked,editable:!box.disabled,locked:box.disabled,
        unready:s.enabled&&!skillReady(s),changed}[mode.value]&&s.name.toLowerCase().includes(term);
      box.parentElement.hidden=!matches;
      if(matches)visible++;
    });
    reset.disabled=!added&&!removed;
    $('#skillScopeCount').textContent=(visible?'显示 '+visible+' / '+boxes.length+' 项':'无匹配技能')+
      ' · 共勾选 '+total+' 项 · 新增 '+added+'，移除 '+removed;
  }
  reset.onclick=()=>{
    for(const [i,box] of boxes.entries())box.checked=!!a.skills[i].enabled;
    if(mode.value==='changed')mode.value='';
    filter();
  };
  query.oninput=mode.onchange=filter;
  query.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)e.preventDefault();};
  $('.skillPicks').onchange=filter;
  filter();
}

function loadBar(active,limit,shared) {
  const n = Number(active), cap = Number(limit);
  if (!Number.isInteger(n) || !Number.isInteger(cap) || !cap) return '<span>未上报并发</span>';
  return `<div class="agentLoad"><progress aria-label="并发占用" max="${cap}" value="${n}"></progress><span>本成员 ${n} / ${shared?'整机共享':'成员上限'} ${cap}</span></div>`;
}
function agentQueue(n,id) {
  const jobs = pool.jobs.filter(j=>(actualAgent(j) || (!j.byRole && j.agent))===id && (actualNode(j)===n.id || j.pin===n.id)).slice(0,10);
  if (!jobs.length) return '<p>最近的任务中暂无该智能体在本机的执行或指定记录。</p>';
  return jobs.map(j=>`<div class="entry">
    <div>${action('job',j.id,esc(role()==='viewer'?j.id:String(j.prompt || j.id).slice(0,100)))}
    <p>${date(j.createdAt)}${j.desktop?' · 桌面任务':''}${j.skill?' · '+esc(j.skill):''}</p></div>
    ${pill(j.status)}</div>`).join('');
}
function dispatchScope(n,id){
  const local=n.reportedAgents?.includes(id),listed=n.allowedAgents?.includes(id);
  const restrictions=[];
  for(const [key,label] of [['*','集群策略'],[n.group,'分组策略']]){
    const ids=key&&Object.hasOwn(pool.policies??{},key)&&pool.policies[key]?.allowedAgents;
    if(ids&&!ids.includes(id))restrictions.push(label);
  }
  return {local,listed,restrictions};
}
function agentView(n,a,connected,trial){
  const policy=a.policy||{},permitted=n.agents.includes(a.id)&&!policy.paused;
  const limit=Math.min(policy.limit||n.slots,n.slots),active=a.active??0;
  // The management endpoint shares its assessment with dispatch preview.
  // Read-only accounts get a local explanation without diagnostic data.
  const status=nodeStatus(n);
  const scope=dispatchScope(n,a.id);
  const excluded=!canOperate()?'未参与调度':!scope.local?(scope.listed?'待本机放行':'本机未授权'):
    scope.listed===false?'设备未选中':scope.restrictions[0]||'未参与调度';
  const inactive=!connected?'待同步':a.workHold?a.workHold:policy.paused?'已暂停':!permitted?excluded:
    status!=='online'?nodeStates[status]:'';
  const capacity=Math.max(0,Math.min(limit-active,n.slots-n.active,n.freeSlots??n.slots));
  const availability=inactive?'unavailable':a.dispatch?.availability||(capacity?'ready':'busy');
  const free=availability==='ready'?Math.min(a.dispatch?.freeSlots??capacity,capacity):0;
  const reason=!connected?'连接中断，请等待重新同步。':a.dispatch?.reason||inactive||
    (n.active>=n.slots?'设备并发已满':active>=limit?'智能体并发已满':'可接单');
  const statusText=inactive||(availability==='busy'?(n.active>=n.slots?'整机已满':'成员已满'):
    availability==='unavailable'?'暂不可用':active?'执行中':'可接单');
  const roles=policy.roles||[];
  const search=[a.id,a.name,...roles,a.model||n.machine?.model,...(a.skills||[]).map(s=>s.name)].join('\n').toLowerCase();
  return {...a,active,limit,scope,paused:!!policy.paused,roles,permitted,trial,availability,free,reason,search,
    label:(a.name?a.name+'（'+a.id+'）':a.id)+(a.isDefault?'（默认）':''),statusText};
}
function agentGrantHelp(n,a){
  if(!showEnrollment()||!$('#warning').hidden)return '';
  const {local,listed,restrictions}=a.scope;
  const join=!listed&&(!local||listed===false);
  if(!join&&local&&!restrictions.length&&(!n.machine?.delegation?.agents||n.machine.delegation.allowedAgents.includes(a.id)))return '';
  const notes=[];
  const delegated=n.machine?.delegation?.agents&&!n.machine.delegation.allowedAgents.includes(a.id);
  if(local&&delegated)notes.push('当前成员通过自动跟随接单。需要单独管理时，可追加本机授权。');
  if(!local&&delegated)notes.push(listed?'已加入设备名单，可在此追加本机授权。':'可在此追加本机授权。若设备已限制接单名单，请另行加入名单。');
  else if(!local)notes.push(listed?'已加入设备名单，待本机放行。':'保存接单名单后，还需在执行机放行。');
  else if(join)notes.push('本机已授权，请将该成员加入设备接单名单。');
  if(restrictions.length)notes.push('仍受'+restrictions.join('和')+'限制，设备设置无法解除。');
  if(a.paused)notes.push('成员已暂停，需另行恢复派单。');
  return `<div class="roGrant">
    <p>${esc(notes.join(''))}</p>
    ${!local&&listed?`<p>${esc(workerGrantHint(n))}</p>`:''}
    <div class="tools">
      ${delegated?extendTool(n,'追加成员授权',a.id):''}
      ${join?button('joinDispatch',a.id,'加入接单范围','primary'):''}
      ${restrictions.length?button('policy','','集群与分组策略'):''}
      <a href="#nodes/${esc(n.id)}/enrollment">核对接入配置 ›</a>
    </div>
  </div>`;
}
function agentDetails(n,selected){
  const manager=canOperate(),main=selected.id,reserved=['main','default'].includes(main);
  const offered=manager&&selected.availability!=='unavailable';
  const hint=selected.availability==='ready'?`当前可再接 ${selected.free} 个普通任务`:
    [selected.reason,$('#warning').hidden?selected.dispatch?.action:''].filter(Boolean).join(' · ');
  const standard=selected.trial?'标准试单匹配 · '+date(selected.trial):'近 24 小时无匹配的标准试单';
  return `<section class="panel inset roProfile">
    <div class="tools">
      <h2>${esc(nodeAgentText(n,main))}</h2>
      ${executionLink('Agent',n.id,main)}
      ${offered?button('agentTask',main,'派发任务','primary'):''}
    </div>
    <div class="roStatus" data-availability="${selected.availability}">
      <span class="dot"></span><span>${esc(hint)}</span>
    </div>
    ${agentGrantHelp(n,selected)}
    ${manager?`<div class="roTrialLine"><span>${esc(standard)}</span>
      <button type="button" id="roTrial" class="simple" ${$('#warning').hidden?'':'disabled'}>${icon('check')}核对标准试单</button></div>`:''}
    ${profileDisplay(n,selected)}
    <div class="tools">
      ${profileControls(n,selected)}
      ${toolsFor(n,'model.set','设置模型',main)}
      ${reserved?'':toolsFor(n,'agent.remove','解绑智能体',main)}
      <button id="roBack" type="button" class="simple">返回本机清单</button>
    </div>
  </section>
  ${deviceSkills(n,selected)}
  <section class="panel inset"><h2>本机近期任务</h2>
    ${manager?'<p class="exLocalNote">此处最多显示 10 条近期关联或指定记录。查看更早的领取和重试，请点击上方「执行记录」。</p>':''}
    ${agentQueue(n,main)}</section>`;
}
function profileDisplay(n,a) {
  const usage = a.usage,names=memberNames();
  const rows = {
    '接单状态':a.statusText, '路由角色':a.roles.map(id=>names.position(n.department,id)).join('、') || '未分配',
    '模型':a.model || n.machine?.model || '跟随本机',
    '并发限制':`整机共享 ${n.slots} 个位置`+(a.policy?.limit ? `，成员单独上限 ${a.policy.limit}`:''),
    '执行 / 指定排队': `${a.active} / ${a.queued ?? '—'}`
  };
  if (usage) {
    rows['累计执行'] = `成功 ${usage.succeeded} 次，失败 ${usage.failed} 次`;
    if(usage.uncertain)rows['结果不明']=usage.uncertain+' 次';
    rows['累计 Token'] = usage.tokens==null?'未上报':Number(usage.tokens).toLocaleString('zh-CN');
    rows['预估费用'] = usage.costUsd==null?'待核算':'$'+Number(usage.costUsd).toFixed(4);
  }
  return infoRows(rows);
}
function profileControls(n,a) {
  if (!isAdmin()) return '';
  return action('profile',a.id,'并发与角色')+
    action('copyBlueprint',a.id,'存为岗位方案')+
    action('toggleAgent',a.id,a.paused?'恢复派单':'暂停派单');
}
const agentPolicyPath = (node,id)=>`nodes/${encodeURIComponent(node)}/agents/${encodeURIComponent(id)}`;
const agentPolicy = a=>({paused:!!a.policy?.paused,roles:a.policy?.roles || [],limit:a.policy?.limit ?? null});
function agentSettings(n,a,guard) {
  const initial=agentPolicy(a);
  const positions=pool.organization?.positions.filter(p=>p.department===n.department&&!p.archived)??[];
  edit('智能体调度设置',`<p>仅更改 ${esc(n.id)} 上的 ${esc(nodeAgentText(n,a.id))}，其他智能体维持当前设置。</p>
    <label>并发上限<input type="number" min="1" max="64" name="limit" value="${esc(initial.limit)}" placeholder="留空跟随本机"></label>
    <p>本机当前允许 ${n.slots} 个任务并行，所有智能体共用这些执行位置。</p>
    <label>路由角色<input name="roles" value="${esc(initial.roles.join(', '))}" placeholder="例如 research,writer"></label>
    ${positions.length?`<label>从本部门添加岗位<select id="agentPosition">${option('','选择岗位…')}${positions.map(p=>option(p.id,agentWithId(p.name,p.id))).join('')}</select></label>`:''}
    <p>岗位 ID 可用逗号分隔。添加岗位后，已获本部门该岗位授权的员工可以向符合条件的智能体派单。</p>
    <label class="tick"><input name="paused" type="checkbox" ${initial.paused?'checked':''}> 暂停向该智能体派单</label>
    <p>已在执行的任务会继续运行。</p>`,'保存设置',async d=>{
      const roles = splitIds(d.get('roles'));
      if (roles.length>32) throw Error('每个智能体最多设置 32 个角色');
      if (!roles.every(id=>/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id))) throw Error('角色 ID 以字母或数字开头，只能包含英文、数字、下划线或短横线，最长 64 字符。');
      const current = machineAgent(findNode(n.id),a.id);
      try{
        guard?.validate();
        if (!current || JSON.stringify(agentPolicy(current))!==JSON.stringify(initial))
          throw Error('智能体配置已变化，请刷新后重新打开。');
        await request(agentPolicyPath(n.id,a.id),{roles,expectedDepartment:n.department,paused:d.has('paused'),
          limit:d.get('limit')?Number(d.get('limit')):null,expected:initial});
      }catch(error){
        if(guard&&!guard.current())return;
        if(guard&&error.status!==400)throw Error(guard.stop(error));
        throw error;
      }
      if(guard&&!guard.current())return;
      return '智能体调度设置已保存';
    });
  const picker=$('#agentPosition');
  if(picker)picker.onchange=()=>{
    const field=editForm.elements.roles;
    if(picker.value)field.value=splitIds(field.value+','+picker.value).join(', ');
    picker.value='';
  };
}

function toggleAgent(n,a) {
  const current = agentPolicy(a);
  return change(agentPolicyPath(n.id,a.id),{...current,paused:!current.paused,expected:current},
    nodeAgentText(n,a.id)+(current.paused?' 已解除暂停，接单仍受本机授权和策略限制':' 已暂停派单，在途任务继续执行'));
}

// A role matches only assigned roles. Each candidate's own skill inventory is authoritative.
function routeCandidates() {
  const {pin,agent,tag,byRole} = form.elements;
  const roleRoute = byRole.value==='role';
  const pairs = [];
  for (const n of pool.nodes) {
    if ((pin.value && pin.value!==n.id) || (tag.value && !n.tags.includes(tag.value))) continue;
    for (const id of n.agents) {
      const a = machineAgent(n,id);
      if (a?.policy?.paused) continue;
      if (roleRoute ? !a?.policy?.roles?.includes(agent.value) : id!==agent.value) continue;
      pairs.push({node:n,id,skills:listReadySkills(n,id),active:a?.active||0,limit:a?.policy?.limit || n.slots});
    }
  }
  return pairs;
}
function routeSuggestions() {
  const {byRole,agent,pin} = form.elements;
  const employee = role()==='employee';
  const byRoleMode = !employee && byRole.value==='role';
  const nodes = pool.nodes.filter(n=>!pin.value || n.id===pin.value);
  const ids = employee ? pool.user?.agents || [] :
    nodes.flatMap(n=>n.agents.flatMap(id=>{
      const a = machineAgent(n,id);
      if (a?.policy?.paused) return [];
      return byRoleMode ? a?.policy?.roles || [] : [id];
    }));
  const choices = [...new Set(ids)].sort();
  $('#agentLabel').textContent = byRoleMode?'路由角色':'智能体 ID';
  agent.placeholder = byRoleMode?'例如 research':'如 main';
  const labels=new Map();
  if(!byRoleMode&&!employee)for(const n of nodes)for(const a of n.machine?.agents||[]){
    if(!labels.has(a.id))labels.set(a.id,a.name||'');
    else if(labels.get(a.id)!==(a.name||''))labels.set(a.id,'');
  }
  update($('#agentList'),choices.map(id=>option(id,labels.get(id)?labels.get(id)+'（'+id+'）':id)).join(''));
  return choices;
}
function initializeRouting() {
  const {byRole,agent,pin} = form.elements;
  byRole.onchange = ()=>{
    const names=routeSuggestions();
    agent.value = byRole.value==='agent' && names.includes('main') ? 'main' : names[0] || '';
    availability();
  };
  pin.onchange = ()=>{
    const names=routeSuggestions();
    if (!form.dataset.reusing && !form.dataset.personalDraft && !names.includes(agent.value) && names.length) agent.value=names[0];
    availability();
  };
}

const powerNames = {
  start:'远程开机', 'power.autorestart':'断电恢复', 'power.schedule':'定时唤醒或开机',
  'power.restart':'重启设备', 'power.shutdown':'关闭设备'
};
const vaultPurposes = {login:'登录凭据',recovery:'FileVault 恢复凭据',remote:'远程访问凭据'};
const itemId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const validRef = value=>typeof value==='string' && itemId.test(value);
const shutdownKind = kind=>['power.restart','power.shutdown'].includes(kind);
const providerName = n=>['NanoMDM','Home Assistant'].includes(n.startProvider)?n.startProvider:'';
const timeZoneName = Intl.DateTimeFormat().resolvedOptions().timeZone;

function powerRestriction(n,kind) {
  if (!isAdmin() || pool.demo || n.mock) return '仅正式环境的管理员可以发起操作。';
  if (kind==='start') {
    if (n.online) return '设备已在线。';
    if (n.active || n.maintenance) return '设备仍有执行任务或运维操作，请先核查。';
    return providerName(n)?'':'未配置可用的远程开机服务。';
  }
  const power = n.machine?.power;
  if (!n.online) return '需要在线的 Worker。';
  if (!power?.operations?.includes(kind)) return '设备未授权此操作。';
  if (n.maintenance || n.openCommand?.status==='pending' || pool.commands.some(c=>c.node===n.id && c.status==='pending'))
    return '请先处理已有运维请求。';
  if (power.pendingPower) return '已有待执行的电源计划，请先核查本机。';
  if (kind==='power.schedule' && power.nextStart) return '已存在定时开机计划。';
  if (kind==='power.autorestart' && typeof power.autoRestart!=='boolean') return '无法确认本机断电恢复状态。';
  if (n.active || (shutdownKind(kind) && !n.paused)) return '请先暂停接单，等待全部任务完成。';
  return '';
}
function powerPage(n,m) {
  if (!isAdmin()) return '';
  const power = m.power || {};
  const vaultReady = pool.vaultEnabled && !pool.demo && !n.mock;
  const details = {
    '远程开机服务':providerName(n) || '未配置',
    '断电恢复':typeof power.autoRestart==='boolean'?(power.autoRestart?'已开启':'已关闭'):'未确认',
    '下次开机计划':power.nextStart ? date(power.nextStart)+' · '+timeZoneName : '暂无已知计划',
    '待执行操作':powerNames[power.pendingPower] || '暂无已知操作',
    FileVault:power.fileVault==='on'?'已开启':power.fileVault==='off'?'已关闭':'状态未知'
  };
  const controls = Object.entries(powerNames).map(([kind,label])=>{
    const why = powerRestriction(n,kind);
    const title = kind==='power.autorestart' && !why ? (power.autoRestart?'关闭':'开启')+label : label;
    return `<div class="entry"><span>${esc(title)}</span>${why?`<p>${esc(why)}</p>`:
      button('powerAction',kind,'发起操作',shutdownKind(kind)?'danger':'')}</div>`;
  }).join('');
  const refs = Object.entries(vaultPurposes).map(([key,title])=>{
    const configured = validRef(n.vault?.[key]);
    return `<div class="entry"><div><strong>${title}</strong><p>${configured?'已关联':'未关联'}</p></div>
      ${vaultReady && configured ? action('vaultOpen',key,'前往保险库') : ''}</div>`;
  }).join('');
  return `<div class="overviewGrid"><div>
    <section class="panel inset">
      <div class="tools"><h2>电源与加密</h2>${toolsFor(n,'probe','刷新状态')}</div>
      ${n.online?'':'<p class="notice">节点失联。当前显示上一次上报结果，离线并不代表设备已关机。</p>'}
      ${infoRows(details)}
      <p>远程开机只请求设备通电或唤醒。开启 FileVault 的 Mac 可能还需要人工解锁，之后再登录用户账户。</p>
      <p>使用 Apple 芯片和 macOS 26 或更高版本时，若已预先启用远程登录且网络可达，可通过 SSH 人工解锁。请提前核对别名和启动阶段的主机密钥。</p>
      ${!pool.demo && !n.mock && validUnlockAlias(n.unlockAlias) ? button('unlock',n.id,'解锁指引') : '<p>尚未配置 SSH 主机别名。</p>'}
      ${validFingerprint(m.fingerprint)?`<div class="entry"><strong>设备指纹</strong>${action('copyFingerprint',n.id,'复制指纹')}</div>
        <pre class="secret">${esc(m.fingerprint)}</pre><p>设备指纹用于绑定开机与解锁配置。SSH 主机密钥须单独核实。</p>`:''}
    </section>
    <section class="panel inset">
      <div class="tools"><h2>Bitwarden 凭据引用</h2>${vaultReady?button('vault',n.id,'管理关联'):''}</div>
      ${vaultReady?`<p>控制台只记录保险库项目 UUID。查看凭据需要在 Bitwarden 中单独认证。</p>${refs}`:
        '<p>未启用保险库关联。请在正式环境配置 Bitwarden 站点。控制台不接收或保存密码及恢复密钥。</p>'}
    </section></div>
    <section class="panel inset powerOperations">
      <h2>单机电源操作</h2>
      <p>仅针对 ${esc(n.id)}。设备系统计划一旦生效，无法从控制台撤销。</p>
      ${!n.paused && n.online && !n.maintenance && !pool.demo ? button('pause',n.id,'暂停接单') : ''}
      ${controls}
      <p>断电恢复用于意外断电后恢复供电。若需正常关机后通电即启动，请另行核对 Apple 系统设置中的“接入电源时启动”是否支持并设为“始终”。</p>
      ${providerName(n)==='Home Assistant'?'<p>Home Assistant 仅为已断开的插座恢复供电，不会关闭正在供电的插座。</p>':''}
      <p>操作提交后，请核对运维记录和设备实际状态，再手动恢复接单。</p>
    </section>
  </div>`;
}

function powerEditor(n,kind) {
  if (!Object.hasOwn(powerNames,kind)) return;
  if (kind!=='start' && operationUnconfirmed()) return;
  const blocked=powerRestriction(n,kind);
  if (blocked) return toast(blocked);
  const power = n.machine?.power || {};
  const enabled = !power.autoRestart;
  const title = (kind==='power.autorestart'?(enabled?'开启':'关闭'):'') + powerNames[kind];
  const extra = {
    'power.autorestart':`<p>设备在交流电中断后恢复供电时，将${enabled?'尝试自动开机':'不再自动开机'}。</p>`,
    'power.schedule':`<label>唤醒或开机时间（${esc(timeZoneName)}）<input type="datetime-local" step="60" name="at" required></label>
      <p>使用当前浏览器时区。请选择至少 6 分钟之后、30 天之内的整分钟。</p>`,
    start:`<p>将通过 ${esc(providerName(n))} 请求开机。请确认设备的真实电源状态，操作不会自动解锁 FileVault 或登录系统。</p>`
  };
  edit(title,`<p class="notice">目标设备为 ${esc(n.name || n.id)}。请先确认授权并核对设备 ID。</p>
    ${extra[kind] || '<p>系统将尝试在约 2 至 3 分钟后执行。请先保存工作并确认有可用的开机与人工解锁方式。已提交的系统计划无法在控制台撤销。</p>'}
    <label>请手动输入设备 ID <strong>${esc(n.id)}</strong><input name="confirm" required autocomplete="off" maxlength="64" spellcheck="false"></label>`,
    '确认'+title,async d=>{
      const current = findNode(n.id);
      if (!current) throw Error('节点已变化，请刷新后重试');
      const reason = powerRestriction(current,kind);
      if (reason) throw Error(reason);
      if (d.get('confirm')!==n.id) throw Error('设备 ID 不一致，未提交');
      const args = {confirm:n.id};
      if (kind==='power.autorestart') {
        if (current.machine?.power?.autoRestart!==power.autoRestart) throw Error('设备电源设置已变化，请重新确认');
        args.enabled=enabled;
      }
      if (kind==='power.schedule') {
        const at=new Date(d.get('at')).getTime(), delta=at-pool.now;
        if (!Number.isSafeInteger(at) || at%60000 || delta<360000 || delta>30*86400000)
          throw Error('请设置未来 6 分钟至 30 天之间的整分钟');
        args.at=at;
      }
      if (kind==='start') {
        await request(endpoint('nodes',n.id,'start'),args);
        return '已发起开机请求，请等待设备上线并核查状态';
      }
      if (!await submitOperation({nodes:[n.id],kind,args})) return;
      location.hash=`nodes/${n.id}/commands`;
      return '请求已加入运维队列，执行结果请以设备实际状态为准';
    });
}

function vaultEditor(n) {
  if (!pool.vaultEnabled || pool.demo || n.mock) return;
  const expected={...n.vault,fingerprint:n.machine?.fingerprint};
  const labels = Object.entries(vaultPurposes).map(([key,label])=>`<label>${label}项目 UUID
    <input name="${key}" type="text" value="${validRef(n.vault?.[key])?esc(n.vault[key]):''}"
      placeholder="仅粘贴项目 UUID，留空解除关联" autocomplete="off" spellcheck="false">
  </label>`).join('');
  edit('管理 Bitwarden 关联',`<p>仅粘贴项目 UUID。请勿输入登录密码、恢复密钥、令牌或保险库链接。</p>${labels}`,
    '保存关联',async d=>{
      const refs={};
      for (const key of Object.keys(vaultPurposes)) {
        const value=d.get(key);
        if (value!=='' && !validRef(value)) throw Error('仅允许保险库项目 UUID');
        refs[key]=value;
      }
      if (Object.keys(refs).some(k=>n.vault?.[k] && !refs[k]) && !confirm('确定解除已清空的保险库关联？')) return false;
      await request(endpoint('nodes',n.id,'vault'),{...refs,expected});
      return '保险库关联已更新';
    });
  // Only allow a complete reference. Ignore unrecognised clipboard content before it reaches the field.
  for (const input of editForm.querySelectorAll('input')) {
    const refuse = ()=>{ $('#editError').textContent='仅允许粘贴完整的项目 UUID，清空可解除关联。'; };
    input.onpaste = event=>{
      event.preventDefault();
      const id=event.clipboardData?.getData('text/plain').trim();
      if (!validRef(id)) return refuse();
      input.value=id;
      $('#editError').textContent='';
    };
    input.ondrop = event=>event.preventDefault();
    input.onbeforeinput = event=>{
      if (event.inputType.startsWith('delete')) {
        event.preventDefault(); input.value=''; $('#editError').textContent=''; return;
      }
      if (!validRef(event.data)) { event.preventDefault(); refuse(); }
    };
    input.oninput = ()=>{
      if (input.value && !validRef(input.value)) { input.value=''; refuse(); }
      else $('#editError').textContent='';
    };
  }
}
async function vaultOpen(n,purpose) {
  const ref=n.vault?.[purpose];
  if (!pool.vaultEnabled || pool.demo || !Object.hasOwn(vaultPurposes,purpose) || !validRef(ref)) return;
  const {url}=await request(endpoint('nodes',n.id,'vault/open'),{purpose});
  const target=URL.parse(url);
  if (!target || target.protocol!=='https:' || url!==target.origin+'/#/vault?itemId='+ref)
    throw Error('保险库链接格式或目标不匹配，已阻止打开');
  info('前往 Bitwarden',`<p>请确认保险库站点为 <strong>${esc(target.origin)}</strong>。项目将在新窗口打开，需另行认证。</p>
    <a href="${esc(url)}" class="launch" target="_blank" rel="noopener noreferrer">打开${vaultPurposes[purpose]}项目</a>`);
}


const validUnlockAlias = name=>typeof name==='string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(name);
const validFingerprint = value=>typeof value==='string' && /^[a-f0-9]{64}$/i.test(value);
function unlockCommand(alias) {
  if (!validUnlockAlias(alias)) throw Error('未配置有效的 SSH 别名');
  return 'ssh -o StrictHostKeyChecking=yes -o ForwardAgent=no -o ClearAllForwardings=yes '+alias;
}
async function unlockGuide(n) {
  if (!isAdmin() || pool.demo || n.mock || !validUnlockAlias(n.unlockAlias)) return;
  const result = await request(endpoint('nodes',n.id,'unlock'),{confirm:n.id});
  if (result.alias!==n.unlockAlias || !validUnlockAlias(result.alias))
    throw Error('SSH 别名与当前设备不一致，请重新核对');
  const command = unlockCommand(result.alias);
  info('FileVault 解锁指引',`<p>请在管理员电脑的终端中预先配置并核实 SSH 别名 <strong>${esc(result.alias)}</strong> 和启动阶段的主机密钥。核对失败时请停止连接。</p>
    <p>适用于已提前启用远程登录且网络可达的 Apple 芯片 Mac，系统须为 macOS 26 或更高版本。</p>
    <pre class="secret" id="unlockCommand">${esc(command)}</pre>
    ${button('copyCommand',n.id,'复制终端命令')}
    <p>请在管理员本机终端执行，并仅在终端提示时输入密码。网页不会执行命令或接收密码。</p>
    <p>成功解锁后，SSH 连接会暂时断开。等待系统启动后，仍需登录桌面。</p>`);
}
async function copyVerified(control,kind,id) {
  if (!isAdmin()) return;
  const current = findNode(id);
  let value;
  if (kind==='copyCommand') {
    value=unlockCommand(current?.unlockAlias);
    if (value!==$('#unlockCommand')?.textContent) throw Error('SSH 别名已变化，请重新核对');
  } else {
    value=current?.machine?.fingerprint;
    if (!validFingerprint(value)) throw Error('尚未上报有效的设备指纹');
  }
  try {
    await navigator.clipboard.writeText(value);
    control.textContent='已复制';
  } catch {
    control.textContent='请手动选择并复制';
  }
}
