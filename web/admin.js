
'use strict';

const roles = {admin:'管理员',operator:'运维员',viewer:'只读用户',employee:'员工'};
const role = () => pool.user?.role || (pool.demo ? 'admin' : 'viewer');
const isAdmin = () => role()==='admin';
const canOperate = () => isAdmin() || role()==='operator';
const roleName = () => isAdmin() ? roles.admin : `${pool.user?.id || ''} · ${roles[role()]}`;
const commandStates = {pending:'待审批',queued:'待执行',running:'执行中',done:'已完成',failed:'失败',review:'待核查',rejected:'已拒绝',cancelled:'已取消'};
const commandNames = {
  probe:'刷新设备信息', 'gateway.start':'启动网关', 'gateway.restart':'重启网关', 'gateway.stop':'停止网关',
  'model.set':'设置模型', 'agent.add':'添加智能体', 'agent.remove':'解绑智能体', 'skill.enable':'启用技能',
  'skill.disable':'停用技能', backup:'备份主配置', restore:'恢复主配置', upgrade:'升级 OpenClaw'
};
const operationName = kind => kind==='agent.skills' ? '设置智能体技能' : powerNames[kind] || commandNames[kind] || kind;
const deviceTabs = {summary:'运行状态', agents:'智能体与技能', power:'电源与安全', backups:'配置备份', commands:'运维记录', jobs:'执行任务'};
const button = (verb,id,label,style='') =>
  `<button type="button" data-action="${verb}" data-id="${esc(id)}" class="${style}">${label}</button>`;
const selectItems = values => values.map(s=>option(s,s)).join('');
const options = labels => Object.entries(labels).map(([key,label])=>option(key,label)).join('');
const splitIds = s => [...new Set(s.split(/[\s,，]+/).filter(Boolean))];
const findNode = id => pool.nodes.find(n=>n.id===id);
const usableAgents = n => n?.agents || [];
const val = (v,unit='') => v===null || v===undefined || v==='' ? '未上报' : esc(v)+unit;
const endpoint = (section,id,action) => `${section}/${encodeURIComponent(id)}/${action}`;
const batch = new Set();
let deviceId = '', deviceTab = '', editHandler = null, hits = null;
let editor, editForm;

function clearWorkspace() {
  resetReadiness();
  resetAttempts();
  resetBlueprints();
  resetAudit();
  resetHistory();
  batch.clear();
  hits = editHandler = null;
  $('#fields').replaceChildren();
  $('#knowledgePicker').replaceChildren();
  $('#invitations').replaceChildren();
  $('#mode').textContent = '';
  $('#toast').hidden = true;
  views.delete($('#content'));
  views.delete($('#detailBody'));
}

function canOpen(view) {
  if (!Object.hasOwn(titles,view)) return false;
  if (role()==='employee') return ['jobs','files'].includes(view);
  if (role()==='viewer' && ['events','commands'].includes(view)) return false;
  if (['users','apps'].includes(view)) return isAdmin();
  if (view==='files' || view==='workflows') return canOperate();
  return true;
}

function configureSession() {
  for (const link of document.querySelectorAll('nav a')) link.hidden = !canOpen(link.hash.slice(1));
  const pending = pool.commands.filter(c=>c.status==='pending').length;
  $('#pendingCount').hidden = !pending;
  $('#pendingCount').textContent = pending;
  $('#appCount').hidden = !isAdmin() || !approvalCount();
  $('#appCount').textContent = isAdmin() ? approvalCount() || '' : '';
  $('#mode').title = [pool.user?.id,pool.user?.department].filter(Boolean).join(' · ');
}

function setupRoute() {
  resetReadiness();
  resetAttempts();
  resetBlueprints();
  resetAudit();
  resetHistory();
  const [name,id,tab] = location.hash.slice(1).split('/');
  page = canOpen(name) ? name : role()==='employee' ? 'jobs' : 'overview';
  deviceId = page==='nodes' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id || '') ? id : '';
  deviceTab = Object.hasOwn(deviceTabs,tab) && (tab!=='commands' || canOperate()) && (tab!=='power' || isAdmin()) ? tab : 'summary';
  batch.clear();
  hits = selected = null;
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  const title = deviceId ? '设备详情' : role()==='employee' && page==='jobs' ? '我的任务' : titles[page];
  $('#title').textContent = title;
  document.title = [deviceId,title,'ClawPool'].filter(Boolean).join(' · ');
  for (const link of document.querySelectorAll('nav a')) {
    if (link.hash === '#' + page) {
      link.setAttribute('aria-current','page');
      link.scrollIntoView?.({block:'nearest',inline:'nearest'});
    } else link.removeAttribute('aria-current');
  }
  $('#addDevice').hidden = !isAdmin() || !['overview','nodes'].includes(page) || !!deviceId;
  $('#create').hidden = role()==='viewer' || !['overview','nodes','jobs'].includes(page);
  const quick = {files:['上传资料',uploadEditor],workflows:['新建工作流',workflowEditor],
    apps:['接入应用',appEditor],users:['添加用户',userEditor],commands:['发起运维',()=>commandEditor([])]}[page];
  $('#contextAction').hidden = !quick || (page==='users' && pool.demo) || (page==='commands' && !canOperate());
  $('#contextAction').textContent = quick?.[0] || '';
  $('#contextAction').onclick = quick?.[1] || null;
  $('#openAudit').hidden = !isAdmin() || page!=='events';
  $('#filters').hidden = page==='overview' || !!deviceId;
  $('#search').value = '';
  $('#search').placeholder = ({
    nodes:'搜索节点、部门、分组、智能体或芯片',jobs:'搜索本页任务、应用或技能',apps:'搜索应用、能力、节点或智能体',usage:'搜索部门或智能体',
    events:'搜索最近 200 条日志',commands:'搜索节点、操作或发起人',users:'搜索用户或部门',
    files:'搜索文件名、部门或上传者',workflows:'搜索工作流或发起人'
  })[page] || '';
  const filters = {nodes:nodeStates,jobs:states,apps:appStatusNames,commands:commandStates,users:roles,
    files:{file:'共享文件',knowledge:'知识资料'},workflows:{running:'执行中',succeeded:'已完成',review:'待核查',failed:'失败',cancelled:'已取消'}};
  $('#status').hidden = !filters[page];
  $('#status').innerHTML = option('',({files:'全部类型',users:'全部角色'})[page] || '全部状态') + options(filters[page] || {});
  if(['jobs','commands','workflows'].includes(page) && Object.hasOwn(filters[page],id))$('#status').value=id;
  $('#status').setAttribute('aria-label',({files:'类型',users:'角色'})[page] || '状态');
  configureJobSearch();
}

// Editors stay separate from live table updates. Replace their content only on explicit user actions.
function edit(title,html,label,submit) {
  $('#editorTitle').textContent = title;
  $('#fields').oninput = null;
  $('#fields').innerHTML = html;
  $('#save').disabled = false;
  $('#editError').textContent = '';
  $('#save').hidden = !submit;
  $('#save').textContent = label || '';
  editHandler = submit || null;
  if (!editor.open) editor.showModal();
  editor.scrollTop = 0;
}
function info(title,html) { edit(title,html); }

function initializeWorkspace() {
  editor = $('#editor');
  editForm = $('#editForm');
  editor.addEventListener('close', () => {
    if (editor.open) return;
    $('#fields').replaceChildren();
    editHandler = null;
  });
  editor.addEventListener('cancel',event=>{ if (submitting) event.preventDefault(); });
  editForm.onsubmit = async event => {
    event.preventDefault();
    if (!editHandler || submitting) return;
    const handler = editHandler;
    const input = new FormData(editForm);
    submitting = $('#save').disabled = true;
    $('#editError').textContent = '';
    try {
      const notice = await handler(input);
      if (editHandler === handler && editor.open) editor.close();
      if (notice) toast(notice);
      await refresh();
    } catch (err) {
      const message = err.message || '操作失败，请检查网络后核对记录';
      if (editor.open) $('#editError').textContent = message;
      else toast(message);
    } finally { submitting = $('#save').disabled = false; }
  };
  $('#content').addEventListener('change',event=>{
    const input = event.target;
    if (!input.matches('[data-select-node]')) return;
    const ids = input.dataset.selectNode ? [input.dataset.selectNode] :
      filteredNodes().map(n=>n.id);
    for (const id of ids) {
      if (input.checked && batch.size < 50) batch.add(id);
      else if (!input.checked) batch.delete(id);
    }
    if (input.checked && ids.some(id=>!batch.has(id))) toast('单批最多选择 50 台');
    syncSelection();
  });
}

async function change(path,data,message) {
  if (submitting) return;
  submitting = true;
  try {
    await request(path,data);
    if (message) toast(message);
    await refresh();
  } finally { submitting = false; }
}

function alertStrip(node) {
  const alerts = pool.alerts.filter(a=>!node || a.node===node);
  if (!alerts.length) return '';
  const line = a=>`<div class="${a.level==='critical'?'critical':''}">
    <strong>${a.level==='critical'?'异常':'提醒'}</strong>
    ${!node && findNode(a.node) ? action('node',a.node,esc(a.node)) : ''}
    <span>${esc(a.message)}</span>
    ${canOperate()&&!node&&findNode(a.node)?button('impact',a.node,'查看影响','simple impactLink'):''}</div>`;
  return `<section class="alerts">${alerts.slice(0,3).map(line).join('')}${alerts.length>3 ?
    `<details><summary>查看其余 ${alerts.length-3} 条提醒</summary>${alerts.slice(3).map(line).join('')}</details>` : ''}</section>`;
}


function filteredNodes() {
  return pool.nodes.filter(n=>statusMatch(nodeStatus(n)) &&
    match(n.id,n.name,n.group,n.department,n.machine?.chip,n.machine?.hostname,...n.agents,...n.tags));
}

function nodeCards(nodes) {
  const multi = canOperate() && page==='nodes';
  if (!nodes.length) return empty(pool.nodes.length ? '没有匹配的节点' : isAdmin() ?
    '暂无节点。点击「接入设备」注册第一台 Mac。' : '暂无接入设备');
  const selector = id=>multi ?
    `<input type="checkbox" class="pick" data-select-node="${esc(id)}" aria-label="${id?'选择 '+esc(id):'选择全部筛选结果'}">` : '';
  return `<div class="panel rack">
    <div class="rackrow rackhead"><span class="deviceName">${selector('')}设备</span><span>状态</span><span>智能体</span><span>CPU</span><span>内存</span><span>并发占用</span><span>操作</span></div>
    ${nodes.map(n=>`<div class="rackrow">
      <div class="deviceName">${selector(n.id)}<svg class="device ${nodeStatus(n)}" aria-hidden="true"><use href="#mini"/></svg>
        <div class="nodeAlias" title="${esc([n.id,n.group,n.department].filter(Boolean).join(' · '))}">
          ${action('node',n.id,esc(n.name || n.id))}
          ${canOperate() && (!n.delivery || n.delivery.pending || n.delivery.blocked || n.delivery.fault || n.delivery.expired)?
            `<small class="deliveryHint ${n.delivery?'hold':''}">${esc(deliveryState(n.delivery))}${n.delivery?.expired?' · 过期清理 '+n.delivery.expired+' 条':''}</small>`:''}
          ${page==='nodes' ? `<small>${esc([n.name && n.id, n.group || n.machine?.chip,n.department].filter(Boolean).join(' · '))}</small>` : ''}
        </div></div>
      ${pill(nodeStatus(n))}
      <div class="roles" title="${esc(n.agents.join('、'))}">${esc(n.agents.slice(0,2).join('、') || '—')}${n.agents.length>2?' +'+(n.agents.length-2):''}</div>
      <div class="telemetry" data-label="CPU">${spark(n,'cpu','CPU')}</div>
      <div class="telemetry" data-label="内存">${spark(n,'memory','内存')}</div>
      <div class="slotcount" data-label="并发"><strong>${n.active}</strong> / ${n.slots}</div>
      ${canOperate() && !n.maintenance && page==='overview' ?
        action(n.paused?'resume':'pause',n.id,n.paused?'恢复接单':'暂停接单') : action('node',n.id,'查看详情')}
    </div>`).join('')}</div>`;
}

function syncSelection() {
  const note = $('#batchSize');
  if (!note) return;
  const shown = filteredNodes().map(n=>n.id);
  const count = shown.filter(id=>batch.has(id)).length;
  for (const input of document.querySelectorAll('[data-select-node]')) {
    const id = input.dataset.selectNode;
    input.checked = id ? batch.has(id) : count>0 && count===shown.length;
    input.indeterminate = !id && count>0 && count<shown.length;
  }
  note.textContent = batch.size ? `已选 ${batch.size} 台` + (batch.size>count ? `（含隐藏的 ${batch.size-count} 台）` : '') : `共 ${shown.length} 台`;
  for (const b of document.querySelectorAll('.batchOnly')) b.hidden = !batch.size;
}

function nodeManagement() {
  if (!deviceId) return `<div class="fleetTools">
    <span>设备可跨网络接入，只需能访问调度服务器的 HTTPS 地址。</span>
    <div class="tools">
      ${canOperate()?button('lateList','','补传结果'):''}
      ${canOperate()?button('blueprints','','岗位方案'+(pool.blueprintSummary?.drift?' · '+pool.blueprintSummary.drift+' 项偏差':'')):''}
      ${isAdmin()?button('policy','','集群与分组策略'):''}
    </div>
    </div>${canOperate() ? `<div class="toolbar">
      <strong id="batchSize"></strong>
      ${button('readiness','',icon('check')+'投产检查','readinessOpen')}
      ${button('clearBatch','','清空选择','simple batchOnly')}
      ${button('batchPause','','暂停接单','batchOnly')}
      ${button('batchResume','','恢复接单','batchOnly')}
      ${button('batchCommand','','批量运维','primary batchOnly')}
    </div>`:''}${nodeCards(filteredNodes())}`;
  const n = findNode(deviceId);
  const back = '<a href="#nodes" class="back">‹ 返回节点列表</a>';
  if (!n) return back + empty('未找到设备，请检查节点 ID 或刷新列表。');
  const m = n.machine || {};
  const operations = canOperate() ?
    `<div class="tools">${button('impact',n.id,'任务追踪')}${button('capacity',n.id,'并发上限')}
      ${!n.maintenance ? button(n.paused?'resume':'pause',n.id,n.paused?'恢复接单':'暂停接单') : ''}
      ${isAdmin()?button('settings',n.id,'设备设置'):''}
      ${isAdmin() && !pool.demo && n.remoteId ? button('connect',n.id,'远程桌面'):''}
      ${button('command',n.id,'发起运维','primary')}</div>` : '';
  const tabs = Object.entries(deviceTabs).filter(([key])=>(key!=='commands'||canOperate()) && (key!=='power'||isAdmin())).map(([id,label])=>
    `<a href="#nodes/${encodeURIComponent(n.id)}/${id}" ${id===deviceTab?'aria-current="page"':''}>${label}</a>`).join('');
  const body = {
    summary:()=>deviceOverview(n,m),agents:()=>deviceAgents(n,m),power:()=>powerPage(n,m),backups:()=>deviceBackups(n,m),
    commands:()=>commandRows(pool.commands.filter(c=>c.node===n.id)),
    jobs:()=>jobTable(pool.jobs.filter(j=>actualNode(j)===n.id || j.pin===n.id))
  };
  return `<div class="rdDeviceLink">${back}${canOperate()?button('readiness',n.id,icon('check')+'投产检查','readinessOpen'):''}</div><section class="panel machine">
    <div class="machineTitle">
      <svg class="machinePic ${nodeStatus(n)}" aria-hidden="true"><use href="#mini"/></svg>
      <div><div class="tools"><h2>${esc(n.name || n.id)}</h2>${pill(nodeStatus(n))}</div>
        <p>${esc([n.name && n.id,n.department,n.group,n.mock && '模拟设备'].filter(Boolean).join(' · ') || m.hostname || '未分组')}</p>
      </div>${operations}
    </div>
    <div class="machineReadings">
      <div><p>芯片与核心</p><b>${val(m.chip)}${m.cores ? ' · '+esc(m.cores)+' 核' : ''}</b></div>
      <div><p>CPU 负载</p>${spark(n,'cpu','CPU')}</div>
      <div><p>内存占用${m.ramGB ? ' / '+esc(m.ramGB)+' GB' : ''}</p>${spark(n,'memory','内存')}</div>
      <div><p>磁盘可用</p><b>${val(m.diskFreeGB,' GB')}</b></div>
      <div><p>执行中 / 并发上限</p><b>${n.active} / ${n.slots}</b></div>
    </div>
    <div class="deviceTabs">${tabs}</div>
  </section>
  ${alertStrip(n.id)}
  <section class="deviceBody">${body[deviceTab]()}</section>`;
}

const infoRows = rows=>'<dl class="facts">'+Object.entries(rows)
  .map(([key,value])=>`<dt>${key}</dt><dd>${esc(value || '—')}</dd>`).join('')+'</dl>';
const toolsFor = (n,kind,label,preset='') => canOperate() ?
  `<button type="button" class="simple" data-action="command" data-id="${esc(n.id)}" data-kind="${esc(kind)}" data-preset="${esc(preset)}">${label}</button>` : '';
function nodeUsage(usage) {
  if (!usage) return '';
  const count = value => value == null ? '未上报' : Number(value).toLocaleString('zh-CN');
  return `<section class="panel inset"><h2>历史用量</h2>${infoRows({
    '成功次数':count(usage.succeeded),'失败次数':count(usage.failed),...(usage.uncertain?{'结果不明':count(usage.uncertain)}:{}),
    '累计 Token':count(usage.tokens),'预估费用':usage.costUsd == null ? '待核算' : '$'+Number(usage.costUsd).toFixed(4)
  })}</section>`;
}
function deviceOverview(n,m) {
  const settings = infoRows({
    '主机名称':m.hostname,'操作系统':m.os,'设备指纹':m.fingerprint,'标签':n.tags.join('、'),
    '上次心跳':n.lastSeen && date(n.lastSeen),'上次探测':m.checkedAt && date(m.checkedAt)
  });
  const remote = !isAdmin() ? '' : `<section class="panel inset">
    <h2>RustDesk 远程桌面</h2>
    ${pool.demo ? '<p>正式环境可为节点绑定 RustDesk ID。即使 Worker 离线，也可尝试通过独立的 RustDesk 客户端连接。</p>' :
      `<p>${n.remoteId ? '已绑定 ID '+esc(n.remoteId) : '请先在目标设备启动 RustDesk 并确认 ID。'} 连接可独立于 Worker 发起，由客户端授权。</p>
      <div class="tools">${button('remote',n.id,n.remoteId?'更改或解绑':'绑定 ID')}
        ${n.remoteId ? button('connect',n.id,'发起连接','primary') : ''}
      </div>`}
    </section>`;
  const managed = m.managed ? '已允许受控写入' : m.managed===false ? '仅探测' : '未上报';
  return `<div class="overviewGrid"><div>
    <section class="panel inset">
      <div class="tools"><h2>OpenClaw 健康状态</h2>${toolsFor(n,'probe','刷新设备信息')}</div>
      ${!n.online ? '<p class="notice">节点离线，下方是最后一次上报的数据。</p>' : ''}
      ${m.error?`<p class="notice">${esc(m.error)}</p>`:''}
      ${infoRows({'OpenClaw 版本':m.version || '未上报','Worker 版本':n.workerVersion || '未上报','网关':typeof m.gateway==='boolean' ? m.gateway?'可达':'不可达':'未上报',
        '默认模型':m.model,'运维权限':managed,'本机并发上限':String(n.localSlots || n.slots),
        '自动降载':n.autoThrottle?'已开启':'未开启','可接单智能体':n.agents.join('、')})}
      <div class="tools">${toolsFor(n,'gateway.start','启动网关')}${toolsFor(n,'gateway.restart','重启网关')}
        ${toolsFor(n,'gateway.stop','停止网关')}${toolsFor(n,'model.set','设置模型')}${toolsFor(n,'upgrade','升级 OpenClaw')}</div>
    </section>${remote}</div>
    <div><section class="panel inset">
      <div class="tools"><h2>设备信息</h2>${isAdmin() && validFingerprint(m.fingerprint) ? action('copyFingerprint',n.id,'复制指纹') : ''}</div>${settings}
      ${canOperate() ? '<p>设备本机设置 WORKER_MANAGED=1 才能执行写操作。可用模型、技能、升级版本和允许解绑的智能体分别由 WORKER_MODELS、WORKER_SKILLS、WORKER_UPGRADES 和 WORKER_REMOVABLE 控制。</p>' : ''}
      ${isAdmin() && !pool.demo && n.dynamic && !n.active && (!n.online || n.paused) ?
        action('revoke',n.id,'注销设备') : ''}
    </section>${deliveryView(n)}${nodeUsage(n.usage)}</div></div>`;
}

function deviceBackups(n,m) {
  return `<div class="panel inset">
    <div class="tools"><h2>主配置备份</h2>${toolsFor(n,'backup','备份主配置')}</div>
    <p>备份和恢复仅涉及本机 OpenClaw 主配置。恢复前请先保留当前配置。</p>
    ${(m.backups || []).map(b=>`<div class="entry"><span>${esc(b)}</span>${toolsFor(n,'restore','恢复此配置',b)}</div>`).join('') || '<p>未收到可恢复的备份记录。</p>'}
  </div>`;
}


function capacityEditor(n) {
  edit('设置并发上限',`<p>${esc(n.id)} 本机最多允许 ${n.localSlots} 个任务并行，当前有效上限 ${n.slots}。</p>
    <label>单机调度上限<input type="number" name="limit" min="1" max="${n.localSlots}" placeholder="留空跟随本机" value="${esc(n.cap ?? '')}"></label>
    <p>分组、集群策略与自动降载可能进一步限制并发。现有任务会继续执行。</p>`,
    '保存上限',async d=>{
      await request(endpoint('nodes',n.id,'capacity'),{limit:d.get('limit')?Number(d.get('limit')):null,expected:n.cap});
      return '并发上限已更新';
    });
}
function rules(data={}) {
  return `<label>智能体范围<select name="scope">
    <option value="all">不额外限制</option>
    <option value="some" ${data.allowedAgents!=null?'selected':''}>仅允许指定 ID</option>
  </select></label>
  <label id="agentsField">允许接单的智能体<input name="allowedAgents" value="${esc(data.allowedAgents?.join(', ') || '')}" placeholder="多个 ID 用逗号分隔"></label>
  <label class="tick"><input type="checkbox" name="autoThrottle" ${(data.localThrottle??data.autoThrottle)?'checked':''}>高负载时自动降低并发</label>
  <p>智能体须同时满足本机授权、单机、分组与集群规则。任一层开启自动降载都会生效。</p>`;
}
function bindScope() {
  const scope = editForm.elements.scope;
  scope.onchange = ()=>{
    $('#agentsField').hidden = scope.value==='all';
    editForm.elements.allowedAgents.required = scope.value==='some';
  };
  scope.onchange();
}
function rulesInput(d) {
  const allowedAgents = d.get('scope')==='all' ? null : splitIds(d.get('allowedAgents'));
  if (allowedAgents && !allowedAgents.length) throw Error('请填写一个或多个智能体 ID');
  return {allowedAgents,autoThrottle:d.has('autoThrottle')};
}
function settingsEditor(n) {
  const expected={name:n.name,group:n.group,department:n.department,
    allowedAgents:n.allowedAgents,autoThrottle:n.localThrottle};
  edit('设备设置',`<p>节点 ID 为 ${esc(n.id)}。变更部门前请先排空执行中的任务。</p>
    <label>设备名称<input name="name" maxlength="64" value="${esc(n.name)}" placeholder="${esc(n.id)}"></label>
    <div class="pair"><label>分组<input name="group" maxlength="64" value="${esc(n.group)}"></label>
    <label>部门<input name="department" maxlength="64" value="${esc(n.department)}"></label></div>
    ${rules(n)}`,'保存设置',async d=>{
      await request(endpoint('nodes',n.id,'settings'),{expected,...rulesInput(d),name:d.get('name').trim(),
        group:d.get('group').trim(),department:d.get('department').trim()});
      return '设备设置已保存';
    });
  bindScope();
}
function policyEditor() {
  const policies = pool.policies || {};
  const groups = [...new Set([...Object.keys(policies),...pool.nodes.map(n=>n.group)])].filter(g=>g && g!=='*');
  edit('集群与分组策略',`<label>策略范围<select name="range">${option('*','全部节点')}${selectItems(groups)}${option('','新建分组策略')}</select></label>
    <label id="newGroup" hidden>分组名称<input maxlength="64" name="group" placeholder="与设备设置中的分组相同"></label>
    <div id="scopeRules"></div>`,'应用策略',async d=>{
      const range = d.get('range'), name = range || d.get('group').trim();
      if (!name || (!range && (name==='*' || groups.includes(name)))) throw Error('请输入未使用的分组名称');
      const body = {name,...rulesInput(d),maxSlots:d.get('limit')?Number(d.get('limit')):null,
        expected:Object.hasOwn(policies,name)?policies[name]:null};
      if (!confirm(`确定更改${name==='*'?'全部节点':`分组「${name}」`}的调度规则？`)) return;
      await request('policies',body);
      return '调度策略已更新';
    });
  const select = editForm.elements.range;
  select.onchange = ()=>{
    const data = Object.hasOwn(policies,select.value)?policies[select.value]:{};
    $('#newGroup').hidden = !!select.value;
    $('#scopeRules').innerHTML = `<label>每台并发上限<input type="number" name="limit" min="1" max="64" placeholder="留空不额外限制" value="${esc(data.maxSlots)}"></label>`+rules(data);
    bindScope();
  };
  select.onchange();
}
function remoteEditor(n) {
  edit('绑定 RustDesk',`<p>${esc(n.id)} 仅保存公开设备 ID。请核对目标 Mac 的 RustDesk 客户端，不要填写密码。</p>
    <label>RustDesk ID<input type="text" name="remoteId" inputmode="numeric" pattern="[1-9][0-9]{5,15}" value="${esc(n.remoteId)}" placeholder="6 至 16 位数字" ${n.remoteId?'':'required'}></label>
    ${n.remoteId?'<p>清空 ID 后保存即可解除绑定。</p>':''}`,'保存绑定',async d=>{
      const remoteId = d.get('remoteId');
      if (!remoteId && !confirm('确定解除这台设备的 RustDesk 绑定？')) return;
      await request(endpoint('nodes',n.id,'remote'),{remoteId});
      return remoteId?'已保存 RustDesk ID':'已解除绑定';
    });
}
function connectEditor(n) {
  edit('申请远程桌面',`<p>目标节点 ${esc(n.id)}，RustDesk ID 为 ${esc(n.remoteId)}。控制台只记录发起申请，实际连接需在 RustDesk 客户端授权。</p>
    <label>连接原因<textarea name="reason" rows="3" required minlength="2" maxlength="120" placeholder="填写维护原因，不要包含密码"></textarea></label>`,'记录申请并获取链接',async d=>{
      const result = await request(endpoint('nodes',n.id,'connect'),{reason:d.get('reason').trim()});
      if (!/^[1-9]\d{5,15}$/.test(result.id) || result.id!==n.remoteId || result.url!=='rustdesk://connection/new/'+n.remoteId)
        throw Error('目标 ID 与绑定记录不符，请重新核对设备');
      info('在 RustDesk 中继续',`<p>已记录连接申请，尚未连接。请在本机打开 RustDesk，按客户端提示完成授权。</p>
        <a class="launch" href="${esc(result.url)}" rel="noreferrer">打开 RustDesk 连接 ${esc(n.id)}</a>
        <p>如果浏览器未能调起应用，请在 RustDesk 中手动输入以下 ID。</p><pre class="secret">${esc(n.remoteId)}</pre>`);
    });
}
function commandPage() {
  const rows = pool.commands.filter(c=>statusMatch(c.status) && match(c.actor,c.node,c.kind,operationName(c.kind),c.message));
  return `<p class="hint">已批准的操作会等节点完成在途任务后执行。失败或结果不明时，先核查本机状态，再恢复接单。</p>${commandRows(rows)}`;
}
function commandRows(rows) {
  return !rows.length ? empty('暂无匹配的运维记录') : `<div class="panel records commands">${rows.map(c=>{
    const args = Object.entries(c.args || {}).map(([k,v])=>`${esc(k)} = ${esc(v)}`).join('，');
    const controls = [];
    if (isAdmin() && c.status==='pending') {
      if (c.actor!==pool.user?.id) controls.push(action('approve',c.id,'批准'));
      controls.push(action('reject',c.id,'拒绝'));
    }
    if (isAdmin() && c.status==='review') controls.push(action('resolve',c.id,'完成核查'));
    if ((c.status==='queued' && isAdmin()) || (['pending','queued'].includes(c.status) && c.actor===pool.user?.id))
      controls.push(action('cancelCommand',c.id,'取消'));
    return `<div class="record">
      <div><strong>${esc(operationName(c.kind))}</strong><p>${findNode(c.node)?action('node',c.node,esc(c.node)):esc(c.node)}</p></div>
      <div>${pill(c.status)}</div>
      <div><span>${args}</span><p>${esc(c.message || commandStates[c.status])}</p></div>
      <div><span>发起人 ${esc(c.actor)}</span><p>${date(c.createdAt)}</p></div>
      <div class="tools">${action('inspect',c.id,'详情')}${controls.join('')}</div>
    </div>`;
  }).join('')}</div>`;
}

function commandFields(kind,nodes,preset) {
  const same = key => {
    const values = n=> (n.machine?.[key] || []).map(x=>key==='agents'?x.id:key==='skills'?x.name:x);
    return nodes.length ? values(nodes[0]).filter(s=>nodes.every(n=>values(n).includes(s))) : [];
  };
  const pick = (name,title,values,emptyLabel) => `<label>${title}<select name="${name}" ${emptyLabel?'':'required'}>
    ${emptyLabel?option('',emptyLabel):option('','请选择')}${selectItems(values)}</select></label>`;
  const model = required=>`<label>模型 ID${required?'':'（可选）'}<input name="model" placeholder="供应商/模型名称" maxlength="192" ${required?'required':''}></label>`;
  const fields = {
    'agent.add':()=>`<label>新智能体 ID<input name="agent" required maxlength="64"></label>${model(false)}<p>创建前请先将新 ID 加入目标设备的 AGENTS 授权列表。</p>`,
    'model.set':()=>pick('agent','设置范围',same('agents'),'默认模型')+model(true),
    'agent.remove':()=>pick('agent','要解绑的智能体',same('agents').filter(a=>!['main','default'].includes(a)))+'<p>解绑会移除配置，保留本机文件。</p>',
    'skill.enable':()=>pick('skill','启用技能',same('skills')),
    'skill.disable':()=>pick('skill','停用技能',same('skills')),
    'backup':()=>'<p>仅备份 OpenClaw 主配置，备份保存在目标设备。</p>',
    'restore':()=>pick('backup','本机备份',same('backups'))+'<p>将覆盖当前 OpenClaw 主配置。真实设备请先停止网关，确认保留了可用备份。</p>',
    'upgrade':()=>'<label>目标版本<input name="version" required placeholder="例如 2026.12.14"></label><p>请填写本机 WORKER_UPGRADES 许可的精确版本。</p>',
    'gateway.stop':()=>'<p>停止网关会影响此设备的 OpenClaw 服务。</p>'
  };
  const blocked = nodes.filter(n=>!n.machine || kind!=='probe' && !n.machine.managed);
  const approval = !isAdmin() && kind!=='probe';
  const conflict = nodes.filter(n=>pool.commands.some(c=>c.node===n.id && ['pending','queued','running','review'].includes(c.status)));
  const alert = !nodes.length || nodes.length>50 ? '请选择 1 至 50 台设备' :
    blocked.length ? '尚未上报或未开启受控管理：'+blocked.map(n=>n.id).join('、') :
    conflict.length ? '已有待处理运维操作：'+conflict.map(n=>n.id).join('、') : '';
  $('#arguments').innerHTML = (fields[kind]?.() || '') + (alert ? `<p class="notice">${esc(alert)}</p>` :
    `<p>${approval?'需要管理员批准。':''}设备完成在途任务后执行。${nodes.some(n=>!n.online)?'离线设备需在请求过期前重新上线。':''}</p>`);
  $('#save').textContent = approval?'申请审批':'提交操作';
  $('#save').disabled = !!alert;
  if (preset) {
    const target = $('#arguments select');
    if (target && [...target.options].some(o=>o.value===preset)) target.value=preset;
  }
}
function commandEditor(initialIds,initialKind='probe',preset='') {
  if (!pool.nodes.length) return info('发起运维','<p>请先接入至少一台设备。</p>');
  const targetSelector = initialIds.length ? `<p>目标设备（${initialIds.length} 台）</p><div class="targetList">${esc(initialIds.join('、'))}</div>` :
    `<fieldset class="picks"><legend>目标设备（最多 50 台）</legend>${pool.nodes.map(n=>
      `<label class="tick"><input type="checkbox" name="nodes" value="${esc(n.id)}">${esc(n.id)} · ${esc(nodeStates[nodeStatus(n)])}</label>`).join('')}</fieldset>`;
  const ids = ()=>initialIds.length ? [...initialIds] : new FormData(editForm).getAll('nodes');
  edit('发起运维',`${targetSelector}
    <label>操作<select name="kind">${options(commandNames)}</select></label>
    <div id="arguments"></div>`,'提交操作',async d=>{
      const nodes = ids(), kind = d.get('kind');
      const args = {};
      for (const key of ['model','agent','version','backup','skill']) {
        const value = d.get(key)?.trim();
        if (value) args[key] = value;
      }
      if ((nodes.length>1 || ['restore','gateway.stop','gateway.restart','agent.remove','upgrade'].includes(kind)) &&
          !confirm(`确认向 ${nodes.length} 台设备提交「${commandNames[kind]}」？\n${nodes.join('、')}`)) return;
      const result = await request('commands',{nodes,kind,args});
      batch.clear();
      if (deviceId) location.hash = `nodes/${deviceId}/commands`;
      else if (page!=='commands') location.hash = 'commands';
      return result.status==='pending'?'已提交，等待管理员审批':'已加入运维队列';
    });
  const select = editForm.elements.kind;
  select.value = initialKind;
  const setup = preset=>commandFields(select.value,ids().map(findNode).filter(Boolean),preset);
  select.onchange = ()=>setup('');
  for (const checkbox of editForm.querySelectorAll('[name=nodes]')) checkbox.onchange = ()=>setup('');
  setup(preset);
}


function usersPage() {
  const rows = pool.users.filter(u=>statusMatch(u.role)&&match(u.id,u.department,...u.agents));
  return `<p class="hint">${pool.demo?'模拟环境不签发真实凭据。':'此处列出已签发令牌且仍启用的用户。'} 员工只能向获授权的智能体派发本部门任务，运维员的设备写入申请需管理员审批。</p>`+
    (!rows.length?empty('暂无匹配的用户'):`<div class="records panel users">${rows.map(u=>`<div class="record">
      <div><strong>${esc(u.id)}</strong><p>${esc(roles[u.role])}</p></div>
      <div><p>所属部门</p>${esc(u.department || '未指定')}</div>
      <div><p>智能体范围</p>${u.role==='employee'?esc(u.agents.join('、')):u.role==='viewer'?'只读':'全部'}</div>
      <div class="tools">${!pool.demo && u.id!==pool.user.id && (u.role!=='admin'||pool.user.id==='admin') ?
        action('revokeUser',u.id,'停用') : ''}</div></div>`).join('')}</div>`);
}
function userEditor() {
  const availableRoles = {employee:'员工',viewer:'只读用户',operator:'运维员'};
  if (pool.user.id==='admin') availableRoles.admin='管理员';
  edit('添加用户',`<label>用户 ID<input name="id" required maxlength="64" placeholder="字母、数字、短横线或下划线"></label>
    <label>角色<select name="role">${options(availableRoles)}</select></label>
    <p id="roleHelp"></p>
    <label>所属部门<input name="department" maxlength="64" placeholder="与目标设备的部门一致"></label>
    <label id="userAgents">允许派单的智能体<input name="agents" placeholder="多个 ID 用逗号分隔"></label>
    <p>访问令牌仅显示一次，请通过安全渠道分发。</p>`,'创建并显示令牌',async d=>{
      const id = d.get('id').trim(), role = d.get('role');
      if (role==='admin' && !confirm(`确定授予 ${id} 管理权限吗？`)) return;
      const {token} = await request('users',{id,role,department:d.get('department').trim(),
        agents:role==='employee'?splitIds(d.get('agents')):[]});
      info('已添加用户',`<p>${esc(id)} 的访问令牌仅显示一次。请立即保存到密码管理器。</p><pre class="secret">${esc(token)}</pre>`);
    });
  const select = editForm.elements.role;
  select.onchange = ()=>{
    $('#userAgents').hidden = select.value!=='employee';
    editForm.elements.agents.required = editForm.elements.department.required = select.value==='employee';
    $('#roleHelp').textContent = {
      employee:'仅查看自己的任务及部门资料。请同时分配部门和智能体。',
      viewer:'只读，无法查阅任务正文、执行结果和资料。',
      operator:'可管理任务、查看各部门资料及申请设备运维。',
      admin:'可维护设备，审批操作及管理业务用户。'
    }[select.value];
  };
  select.onchange();
}

function workflowsPage() {
  const rows = pool.workflows.filter(w=>statusMatch(w.status)&&match(w.id,w.name,w.actor));
  return `<p class="hint">步骤按顺序执行，下一步会收到上一步的输出。点击当前任务查看详情与完整结果。</p>`+
    (!rows.length?empty('暂无匹配的工作流'):`<div class="records panel flows">${rows.map(w=>`<div class="record">
      <div><strong>${esc(w.name)}</strong><p>${esc(w.actor)} · ${date(w.createdAt)}</p></div>
      <div>${pill(w.status)}</div>
      <div><p>当前步骤 ${Number(w.step)} / ${Number(w.total)}</p>
        <progress aria-label="当前步骤" value="${Number(w.step)}" max="${Number(w.total)}"></progress></div>
      <div class="tools">${action('job',w.jobId,w.status==='succeeded'?'查看结果':'当前任务')}
      ${['running','review'].includes(w.status)?action('stopFlow',w.id,'取消工作流'):''}</div>
    </div>`).join('')}</div>`);
}
function workflowEditor() {
  let requestId = crypto.randomUUID();
  edit('新建工作流',`<label>流程名称<input name="name" required maxlength="64"></label>
    <p>设置 2 至 12 个步骤。每步最多 2000 字，前一步的结果会作为下一步的参考资料。</p>
    <datalist id="flowAgents">${selectItems(list(pool.nodes,'agents'))}</datalist>
    <datalist id="flowRoles">${selectItems([...new Set(pool.nodes.flatMap(n=>(n.machine?.agents||[]).flatMap(a=>a.policy?.roles||[])))])}</datalist>
    <div id="steps"></div>${button('addStep','','添加步骤')}`,'启动工作流',async d=>{
      const steps = [...$('#steps').children].map(row=>{
        const input = name=>row.querySelector(`[name="${name}"]`).value.trim();
        return {agent:input('agent'),byRole:input('route')==='role',prompt:input('prompt'),tag:input('tag'),
          pin:input('pin'),skill:input('skill'),desktop:row.querySelector('[name=desktop]').checked};
      });
      await request('workflows',{name:d.get('name').trim(),steps,requestId});
      return '工作流已启动';
    });
  $('#fields').oninput = ()=>{ requestId=crypto.randomUUID(); };
  addStep();
  addStep();
}
function stepLabels() {
  const rows = [...$('#steps').children];
  for (const [i,row] of rows.entries()) {
    row.querySelector('strong').textContent = '步骤 '+(i+1);
    row.querySelector('button').hidden = rows.length<=2;
  }
  $('#fields button[data-action="addStep"]').hidden = rows.length>=12;
}
function addStep() {
  if ($('#steps').children.length>=12) return;
  const section = document.createElement('div');
  section.className = 'flowStep';
  section.innerHTML = `<div class="entry"><strong></strong>${action('removeStep','','移除')}</div>
    <div class="pair"><label>派单方式<select name="route"><option value="agent">指定智能体</option><option value="role">按角色分配</option></select></label>
      <label><span data-agent>智能体 ID</span><input name="agent" list="flowAgents" required maxlength="64"></label></div>
    <label>步骤指令<textarea name="prompt" rows="2" required maxlength="2000"></textarea></label>
    <div class="pair"><label>标签要求<input name="tag" maxlength="64" placeholder="可选"></label>
      <label>执行节点<select name="pin">${option('','自动调度')}${selectItems(pool.nodes.map(n=>n.id))}</select></label></div>`;
  section.insertAdjacentHTML('beforeend',`<div class="pair"><label>技能要求<input name="skill" maxlength="100" placeholder="可选"></label>
    <label class="tick"><input type="checkbox" name="desktop">独占桌面</label></div>`);
  section.querySelector('[name=route]').onchange=e=>{
    const byRole=e.target.value==='role';
    section.querySelector('[data-agent]').textContent=byRole?'路由角色':'智能体 ID';
    const field=section.querySelector('[name=agent]');
    field.value='';
    field.setAttribute('list',byRole?'flowRoles':'flowAgents');
  };
  $('#steps').append(section);
  stepLabels();
  $('#fields').oninput();
}

const formatSize = size=> size>=1048576 ? (size/1048576).toFixed(2)+' MiB' :
  size>=1024 ? (size/1024).toFixed(1)+' KiB' : Number(size)+' B';
function filesPage() {
  const rows = pool.files.filter(f=>statusMatch(f.kind) && match(f.name,f.department,f.owner));
  const results = hits ? `<section class="panel inset"><div class="tools">
    <h2>“${esc(hits.q)}” 的知识检索结果</h2>${action('clearHits','','关闭结果')}</div>
    ${hits.rows.map(hit=>`<div class="entry">
      <div><strong>${esc(hit.name)}</strong><p>${esc(hit.snippet)}</p></div>
      ${action('cite',hit.id,'引用到任务')}</div>`).join('')||'<p>没有找到相关知识，请更换关键词。</p>'}</section>` : '';
  return `<div class="fleetTools"><p>${role()==='employee' ? esc(pool.user.department)+' 部门资料。' : '可查看全部部门资料。'}知识资料支持内容检索，可随任务发送给智能体。</p>
    ${button('lookup','','检索知识内容')}</div>
    ${results}<section>${!rows.length ? empty('暂无匹配的资料。点击「上传资料」添加第一份文件。') :
    `<div class="records panel files">${rows.map(f=>`<div class="record">
      <div><strong>${esc(f.name)}</strong><p>${f.kind==='knowledge'?'知识资料':'共享文件'} · ${formatSize(f.size)}</p></div>
      <div><p>所属部门</p>${esc(f.department || '未分配')}</div>
      <div><span>${esc(f.owner)}</span><p>${date(f.createdAt)}</p></div>
      <div class="tools">${f.kind==='knowledge' ? action('cite',f.id,'引用到任务') : ''}
        ${action('download',f.id,'下载')}${isAdmin()||f.owner===pool.user.id?action('deleteFile',f.id,'删除'):''}</div>
    </div>`).join('')}</div>`}</section>`;
}
function lookupEditor() {
  edit('检索知识内容',`<label>关键词<input name="q" required maxlength="100" value="${esc(hits?.q)}"></label>
    <p>在可访问的知识文件名和正文中检索，最多显示 40 条结果。</p>`,'检索',async d=>{
      const q = d.get('q').trim();
      const result = await request('knowledge?q='+encodeURIComponent(q));
      hits = {q,rows:result.hits};
    });
}
function displayKnowledge(id) {
  const docs = pool.files.filter(f=>f.kind==='knowledge');
  const selectedHit = hits?.rows.find(hit=>hit.id===id);
  if (selectedHit && !docs.some(f=>f.id===id)) docs.push(selectedHit);
  const picker = $('#knowledgePicker');
  picker.hidden = !docs.length;
  picker.innerHTML = !docs.length?'':`<details ${id?'open':''}>
    <summary>引用知识资料（最多 3 份）</summary>
    <p>将引用每份资料开头约 4000 字，计入任务总长度。提交前请核对智能体的数据访问范围。</p>
    <div class="picks">${docs.map(f=>`<label class="tick"><input type="checkbox" name="knowledge" value="${esc(f.id)}" ${f.id===id?'checked':''}>${esc(f.name)} ${esc(f.department)}</label>`).join('')}</div>
  </details>`;
}
function uploadEditor() {
  edit('上传资料',`<label>资料类型<select name="kind">${option('file','共享文件')}${option('knowledge','知识资料')}</select></label>
    <label>所属部门<input name="department" maxlength="64" value="${esc(pool.user?.department)}" ${role()==='employee'?'readonly':''}></label>
    <label>选择文件<input type="file" name="document" required></label>
    <p>共享文件最大 5 MiB。知识资料限 512 KiB 以内的 UTF-8 编码 txt、md、csv 或 json 文件。每位用户可保存 512 MiB 资料。</p>`,'上传',async d=>{
      const file = d.get('document'), kind=d.get('kind');
      if (!file.size || file.size>5242880) throw Error('请选择大小在 1 字节至 5 MiB 之间的文件');
      if (kind==='knowledge') {
        if (!/\.(txt|md|csv|json)$/i.test(file.name) || file.size>524288) throw Error('知识资料要求 512 KiB 以内的 txt、md、csv 或 json 文件');
        try { new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer()); }
        catch { throw Error('请使用 UTF-8 编码的文件'); }
      }
      const data = await new Promise((resolve,reject)=>{
        const reader = new FileReader();
        reader.onload = ()=>resolve(reader.result.split(',')[1]);
        reader.onerror = ()=>reject(Error('无法读取文件'));
        reader.readAsDataURL(file);
      });
      await request('files',{name:file.name,department:d.get('department').trim(),kind,data,type:file.type});
      $('#search').value = $('#status').value = '';
      return '资料已上传';
    });
  editForm.elements.kind.onchange = ()=>{
    editForm.elements.document.accept = editForm.elements.kind.value==='knowledge'?'.txt,.md,.csv,.json':'';
  };
}
async function download(id) {
  const result = await request('files/'+encodeURIComponent(id));
  const bytes = Uint8Array.from(atob(result.data),c=>c.charCodeAt(0));
  const link = document.createElement('a');
  link.download = result.name.replace(/[\\/\u0000-\u001f\u202a-\u202e]/g,'_');
  link.href = URL.createObjectURL(new Blob([bytes],{type:'application/octet-stream'}));
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),30000);
}


async function processBatch(verb) {
  const ids = [...batch];
  const paused = verb==='pause';
  const name = paused?'暂停接单':'恢复接单';
  if (!ids.length || ids.length>50 || !confirm(`对所选 ${ids.length} 台设备${name}？任一设备无法变更时，整批取消。\n${ids.join('、')}`)) return;
  const token = sessionStorage.getItem(tokenKey);
  const current = ()=>pool && canOperate() && sessionStorage.getItem(tokenKey)===token;
  submitting = true;
  try {
    const {changed,unchanged} = await request('nodes/intake',{ids,paused});
    if (!current()) return;
    for (const id of ids) batch.delete(id);
    syncSelection();
    toast(changed?`已对 ${changed} 台设备${name}` + (unchanged?`，另有 ${unchanged} 台无需更改`:''):
      `所选 ${unchanged} 台设备均无需更改`);
    await refresh();
  } catch (error) {
    if (!current()) return;
    const rejected = [400,403,404,409].includes(error.status);
    const title = rejected?'整批未更改':'批量操作结果待核实';
    const note = rejected?error.message:'未收到确认。请刷新节点列表，核对所选设备的接单状态后再操作。';
    if (page==='nodes' && !deviceId && !editor.open) info(title,'<p>'+esc(note)+'</p>');
    else toast(title+'。'+note);
    void refresh();
  } finally { submitting=false; }
}

async function handleWorkspaceAction(control) {
  const {action:verb,id,kind,preset} = control.dataset;
  const node = findNode(id);
  switch (verb) {
    case 'readiness': if(canOperate())return openReadiness(id?[id]:[...batch]);return;
    case 'lateList': return openLateList();
    case 'deliveryQueue': return deliveryQueue();
    case 'impactList': return openImpact();
    case 'impact': return openImpact(id);
    case 'waiting': return openWaiting();
    case 'diagnose': return openDiagnostic(id);
    case 'snapshotInfo': return canOperate() && backupGuide();
    case 'jobHistory': return openHistory(id);
    case 'resolveJob': case 'firstConnect': case 'firstJob': case 'openGuide': case 'copyText': case 'clearTicket':
    case 'appCreate': case 'appRotate': case 'appRevoke': case 'appReview': case 'appReject':
    case 'appConnect': case 'appJobs': case 'appClone': case 'capAdd': case 'capRemove':
      return portalAction(control);
    case 'clearBatch': batch.clear(); return syncSelection();
    case 'batchPause': return processBatch('pause');
    case 'batchResume': return processBatch('resume');
    case 'batchCommand': return commandEditor([...batch]);
    case 'policy': return policyEditor();
    case 'settings': return settingsEditor(node);
    case 'capacity': return capacityEditor(node);
    case 'remote': return remoteEditor(node);
    case 'connect': return connectEditor(node);
    case 'command': return commandEditor([id],kind,preset);
    case 'editSkills': {
      const current = findNode(deviceId);
      return skillScopeEditor(current,machineAgent(current,id));
    }
    case 'agentTask': return compose('',id);
    case 'blueprints': if(canOperate())return openBlueprints({nodes:[...batch]});return;
    case 'copyBlueprint': if(isAdmin()&&deviceId)return openBlueprints({source:{node:deviceId,agent:id}});return;
    case 'profile':
    case 'toggleAgent': {
      if (!isAdmin()) return;
      const current=findNode(deviceId), member=machineAgent(current,id);
      if (!member) return toast('目标智能体已变化，请刷新后重试');
      return verb==='profile'?agentSettings(current,member):toggleAgent(current,member);
    }
    case 'unlock': return unlockGuide(findNode(id));
    case 'copyCommand': case 'copyFingerprint': return copyVerified(control,verb,id);
    case 'powerAction': return isAdmin() && powerEditor(findNode(deviceId),id);
    case 'vault': return isAdmin() && vaultEditor(findNode(deviceId));
    case 'vaultOpen': return isAdmin() && vaultOpen(findNode(deviceId),id);
    case 'addStep': addStep(); return $('#steps .flowStep:last-child input').focus();
    case 'removeStep':
      if ($('#steps').children.length>2) {
        control.closest('.flowStep').remove();
        stepLabels();
        $('#fields').oninput();
      }
      return;
    case 'stopFlow':
      if (confirm('取消工作流后不会继续后续步骤。已经执行中的任务仍可能完成，确定取消吗？'))
        return change(endpoint('workflows',id,'cancel'),{},'工作流已取消');
      return;
    case 'revokeUser':
      if (confirm(`确定停用用户 ${id}？令牌将立即失效，待处理任务和未完成流程将取消。该 ID 不可复用。`))
        return change(endpoint('users',id,'revoke'),{},'已停用用户');
      return;
    case 'deleteFile':
      if (confirm(`确定永久删除「${pool.files.find(f=>f.id===id)?.name}」？`)) {
        hits=null;
        return change(endpoint('files',id,'delete'),{},'资料已删除');
      }
      return;
    case 'download': return download(id);
    case 'cite': return compose(id);
    case 'lookup': return lookupEditor();
    case 'clearHits': hits=null; return render();
    case 'inspect': case 'approve': case 'reject': case 'cancelCommand': case 'resolve': {
      const operation = pool.commands.find(c=>c.id===id);
      if (!operation) return toast('记录已更新，请重新选择');
      const c = operation, args = JSON.stringify(c.args);
      if (verb==='inspect') return info('运维详情',infoRows({
        '操作 ID':id,'目标节点':c.node,'操作':operationName(c.kind),'参数':args,'状态':commandStates[c.status],
        '发起人':c.actor,'提交时间':date(c.createdAt),'更新时间':date(c.updatedAt),'执行消息':c.message
      }));
      const prompt = {approve:'批准后将排空节点并执行操作。',reject:'确定拒绝此申请？',
        cancelCommand:'确定取消此操作？',resolve:'确认已在目标设备核查结果？此记录将标为失败，不会重放。请另行恢复接单。'};
      if (confirm(`${prompt[verb]}\n${c.node} · ${operationName(c.kind)}\n${args}`)) {
        return change(endpoint('commands',id,verb==='cancelCommand'?'cancel':verb),{},'运维记录已更新');
      }
      return;
    }
  }
}
