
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
// Dedicated editors validate these actions. Keep them out of the generic command picker.
const operationLabels = {...commandNames,'dispatch.extend':'扩展接单授权','agent.skills':'设置智能体技能','worker.update':'升级 Worker','config.apply':'更新设备配置','remote.scan':'读取远程清单','remote.apply':'远程管理变更'};
const operationName = kind => powerNames[kind] || operationLabels[kind] || kind;
const deviceTabs = {summary:'运行状态', location:'网络与位置', enrollment:'接入配置', agents:'智能体与技能', power:'电源与安全', backups:'配置备份', commands:'运维记录', jobs:'执行任务'};
const button = (verb,id,label,style='') =>
  `<button type="button" data-action="${verb}" data-id="${esc(id)}" class="${style}">${label}</button>`;
const selectItems = values => values.map(s=>option(s,s)).join('');
const options = labels => Object.entries(labels).map(([key,label])=>option(key,label)).join('');
const splitIds = s => [...new Set(s.split(/[\s,，]+/).filter(Boolean))];
const findNode = id => pool.nodes.find(n=>n.id===id);
const usableAgents = n => n?.agents || [];
const showEnrollment = ()=>isAdmin()&&!pool.demo;
const deviceTabAllowed = tab => (tab!=='location'||isAdmin())&&(tab!=='commands'||canOperate())&&(tab!=='power'||isAdmin())&&(tab!=='enrollment'||showEnrollment());
const agentWithId = (name,id)=>name&&name!==id?name+'（'+id+'）':id;
const nodeAgentText = (n,id)=>agentWithId(machineAgent(n,id)?.name,id);
const nodeAgentList = (n,ids)=>{
  if(ids.length<4)return ids.map(id=>nodeAgentText(n,id)).join('、');
  const names=new Map((n.machine?.agents??[]).map(a=>[a.id,a.name]));
  return ids.map(id=>agentWithId(names.get(id),id)).join('、');
};
const val = (v,unit='') => v===null || v===undefined || v==='' ? '未上报' : esc(v)+unit;
const endpoint = (section,id,action) => `${section}/${encodeURIComponent(id)}/${action}`;
const batch = new Set();
let deviceId = '', deviceTab = '', editHandler = null;
let editor, editForm;
let remoteView=0, remoteOpening=false;

function clearWorkspace() {
  workerSelection=null;
  remoteView++;
  enrollmentView=null;
  resetJobResolution();
  nodeList.reset();
  resetFollowing();
  resetSent();
  resetLibrary();
  resetReuse();
  resetCoverage();
  resetConnections();
  resetLoad();
  resetResults();
  clearLoadHistory();
  resetExecutions();
  resetProgress();
  resetQueueAnalysis();
  resetDirectory();
  resetFlows();
  resetOperations(true);
  resetOperationBatches(true);
  resetAppOrders(true);
  clearPersonalToken();
  resetAppReceipts();
  resetAppGrants();
  resetApprovals();
  resetReadiness();
  resetAttempts();
  resetBlueprints();
  resetAudit();
  resetHistory();
  batch.clear();
  editHandler = null;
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
  if (view==='analytics'||view==='staff'||view==='teams'||view==='studio'||view==='automation')return !pool.demo&&canOperate();
  if (view==='marketplace'||view==='messages'||view==='chat'||view==='drive'||view==='knowledge') return !pool.demo&&(canOperate()||role()==='employee');
  if (view==='results'||view==='sent'||view==='following') return canOperate() || role()==='employee';
  if (view==='workbench') return role()==='employee'&&!pool.demo;
  if (view==='progress') return role()==='employee';
  if (role()==='employee') return ['jobs','files'].includes(view);
  if (role()==='viewer' && ['events','commands'].includes(view)) return false;
  if (view==='skillMarket'||view==='apiCenter'||view==='remote'||view==='models'||view==='certificates'||view==='openclaw'||view==='management') return isAdmin()&&!pool.demo;
  if (['users','apps','appOrders','coverage'].includes(view)) return isAdmin();
  if (view==='operationBatches' || view==='files' || view==='workflows' || view==='agents' || view==='queue' || view==='executions' || view==='load' || view==='connections') return canOperate();
  return true;
}

function configureSession() {
  for(const el of document.querySelectorAll('[data-outage-minutes]'))el.textContent=pool.outagePolicy?.minutes??2;
  const badge=$('#cmBadge');
  badge.hidden=!certificateAlert()&&!(isAdmin()&&!pool.demo&&pool.tlsCertificates?.some(c=>c.status!=='ok'||c.nameMatches===false));
  const pending = pool.commandCounts?.pending ?? pool.commands.filter(c=>c.status==='pending').length;
  $('#pendingCount').hidden = !pending;
  $('#pendingCount').textContent = pending;
  $('#appCount').hidden = !isAdmin() || !approvalCount();
  $('#appCount').textContent = isAdmin() ? approvalCount() || '' : '';
  $('#navJobsLabel').textContent=role()==='employee'?'我的任务':'任务队列';
  syncFollowBadge();
  syncMessageBadge();
  moduleNavigation.configure();
  $('#mode').title = [pool.user?.id,pool.user?.department].filter(Boolean).join(' · ');
}

function setupRoute() {
  if(location.hash!=='#management/versions')workerSelection=null;
  remoteView++;
  enrollmentView=null;
  resetJobResolution();
  resetFollowing();
  resetSent();
  resetLibrary();
  resetReuse();
  resetCoverage();
  resetConnections();
  resetLoad();
  resetResults();
  resetExecutions();
  resetProgress();
  resetQueueAnalysis();
  resetOperations();
  resetOperationBatches();
  closeAppOrderDetail();
  resetAppOrders();
  resetDirectory();
  resetFlows();
  clearPersonalToken();
  resetAppReceipts();
  resetAppGrants();
  resetApprovals();
  resetReadiness();
  resetAttempts();
  resetBlueprints();
  resetAudit();
  resetHistory();
  const [name,requestedId,tab] = location.hash.slice(1).replace(/^executions\?.*/, 'executions').split('/');
  page = canOpen(name) ? name : role()==='employee' ? ((!name||name==='overview')&&canOpen('workbench')?'workbench':'jobs') : 'overview';
  const id=page===name?requestedId:undefined;
  deviceId = page==='nodes' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id || '') ? id : '';
  deviceTab = Object.hasOwn(deviceTabs,tab) && deviceTabAllowed(tab) ? tab : 'summary';
  batch.clear();
  selected = null;
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  const tabs=page==='management'?managementTabs():null;
  const subTitle=tabs&&Object.hasOwn(tabs,id)?tabs[id]:
    page==='users'&&pool.demo?'':moduleNavigation.title(page+'/'+id);
  const title = deviceId ? '设备详情' : subTitle||moduleNavigation.title(page);
  // Keep the original bookmark so it can be reopened with a different role.
  const fallback=name&&page!==name&&!(name==='overview'&&role()==='employee');
  const restrictedTab=deviceId&&Object.hasOwn(deviceTabs,tab)&&!deviceTabAllowed(tab);
  const notice=$('#routeNotice');
  notice.hidden=!fallback&&!restrictedTab;
  notice.textContent=notice.hidden?'':restrictedTab?'当前账号无权查看该设备页面，已显示运行状态。':
    (Object.hasOwn(titles,name)?'当前账号无法访问此页面':'未找到此页面')+'，已显示「'+title+'」。';
  $('#title').textContent = title;
  document.title = [deviceId,title,'ClawPool'].filter(Boolean).join(' · ');
  moduleNavigation.sync();
  $('#teamLink').hidden=!canOpen('teams')||!['workflows','agents','chat'].includes(page);
  $('#addDevice').hidden = !isAdmin() || !['overview','nodes'].includes(page) || !!deviceId;
  $('#create').hidden = role()==='viewer' || !['overview','workbench','nodes','jobs','sent','following'].includes(page);
  const directoryTab=page==='users'&&!pool.demo&&['departments','positions'].includes(id);
  const quick = {files:['上传资料',uploadEditor],workflows:['新建工作流',workflowEditor],
    apps:['接入应用',appEditor],users:[pool.demo?'查看派单目标':'添加用户',()=>userEditor()],commands:['发起运维',()=>commandEditor([])]}[page];
  $('#contextAction').hidden = directoryTab || !quick || (page==='commands' && !canOperate());
  $('#contextAction').innerHTML = quick ? icon(({files:'updateIcon',users:'people',commands:'controls',apps:'plug'})[page]||'add')+esc(quick[0]) : '';
  $('#contextAction').onclick = quick?.[1] || null;
  $('#openAudit').hidden = !isAdmin() || page!=='events';
  $('#filters').hidden = ['overview','workbench','analytics','marketplace','messages','chat','knowledge','drive','skillMarket','remote','apiCenter','models','teams','staff','studio','automation','agents','workflows','commands','operationBatches','appOrders','queue','progress','sent','following','results','executions','load','connections','certificates','openclaw','management','coverage','files'].includes(page) || !!deviceId;
  $('#search').value = '';
  $('#search').placeholder = ({
    nodes:'搜设备或智能体',jobs:'搜索本页任务、应用或技能',apps:'搜应用、平台、负责人、能力或设备',usage:'搜索部门或智能体',
    events:'搜索最近 200 条日志',commands:'搜索节点、操作或发起人',users:'搜索用户、部门、智能体或岗位',
    workflows:'搜索工作流或发起人'
  })[page] || '';
  const filters = {nodes:nodeStates,jobs:states,apps:appFilters,commands:commandStates,users:roles,
    workflows:{running:'执行中',succeeded:'已完成',review:'待核查',failed:'失败',cancelled:'已取消'}};
  $('#status').hidden = directoryTab || !filters[page];
  $('#status').innerHTML = option('',page==='users'?'全部角色':'全部状态') + options(filters[page] || {});
  if(['jobs','commands','workflows'].includes(page) && Object.hasOwn(filters[page],id))$('#status').value=id;
  $('#status').setAttribute('aria-label',page==='users'?'角色':'状态');
  if(page==='apps')restoreAppSearch();
  nodeList.route();
  configureJobSearch();
}

// Editors stay separate from live table updates. Replace their content only on explicit user actions.
function edit(title,html,label,submit) {
  $('#editorTitle').textContent = title;
  $('#fields').oninput = null;
  $('#fields').inert = false;
  editForm.removeAttribute('aria-busy');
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
  initializeAccountPrivacy();
  initializeAppGrants();
  initializeApprovals();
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
    // Snapshot first. Keep field values readable by the handler, but don't
    // let edits made after submission disappear when the dialog closes.
    const label = $('#save').textContent;
    submitting = $('#save').disabled = true;
    $('#save').textContent = '提交中…';
    $('#fields').inert = true;
    editForm.setAttribute('aria-busy','true');
    $('#editError').textContent = '';
    try {
      const notice = await handler(input);
      if (notice===false) return;
      if (editHandler === handler && editor.open) editor.close();
      if (notice) toast(notice);
      await refresh();
    } catch (err) {
      const message = err.message || '操作失败，请检查网络后核对记录';
      if (editor.open) $('#editError').textContent = message;
      else toast(message);
    } finally {
      submitting = false;
      // A preview can replace this editor with a confirmation step that starts locked.
      if (editHandler === handler) {
        $('#fields').inert = false;
        editForm.removeAttribute('aria-busy');
        if ($('#save').textContent === '提交中…') $('#save').textContent = label;
        $('#save').disabled = false;
      }
    }
  };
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
  const alerts = pool.alerts.filter(a=>!node || a.node===node)
    .sort((a,b)=>Number(b.level==='critical')-Number(a.level==='critical'));
  if (!alerts.length) return '';
  const line = a=>`<div class="${a.level==='critical'?'critical':''}">
    <strong>${a.level==='critical'?'异常':'提醒'}</strong>
    ${!node && findNode(a.node) ? action('node',a.node,esc(a.node)) : ''}
    <span>${esc(a.message)}</span>
    ${canOperate()&&!node&&findNode(a.node)?button('impact',a.node,'查看影响','simple impactLink'):''}</div>`;
  return `<section class="alerts">${alerts.slice(0,3).map(line).join('')}${alerts.length>3 ?
    `<details><summary>查看其余 ${alerts.length-3} 条提醒</summary>${alerts.slice(3).map(line).join('')}</details>` : ''}</section>`;
}


function nodeCards(nodes) {
  const multi = canOperate() && page==='nodes';
  if (!nodes.length) return empty(pool.nodes.length ? '没有匹配的节点' : isAdmin() ?
    '暂无节点。点击「接入设备」注册第一台 Mac。' : '暂无接入设备');
  const selector = id=>multi ?
    `<input type="checkbox" class="pick" data-select-node="${esc(id)}" aria-label="${id?'选择 '+esc(id):'选择本页全部设备'}">` : '';
  return `<div class="panel rack">
    <div class="rackrow rackhead"><span class="deviceName">${selector('')}设备</span><span>状态</span><span>智能体</span><span>CPU</span><span>内存</span><span>并发占用</span><span>操作</span></div>
    ${nodes.map(n=>`<div class="rackrow" data-node-id="${esc(n.id)}">
      <div class="deviceName">${selector(n.id)}<svg class="device ${nodeStatus(n)}" aria-hidden="true"><use href="#mini"/></svg>
        <div class="nodeAlias" title="${esc([n.id,n.group,n.department].filter(Boolean).join(' · '))}">
          ${action('node',n.id,esc(n.name || n.id))}
          ${page!=='nodes'&&n.name?`<small>${esc(n.id)}</small>`:''}
          ${n.setupPending&&showEnrollment()?`<a class="setupLink" href="#nodes/${esc(n.id)}/enrollment">待勾选接单设置 ›</a>`:''}
          ${canOperate() && (!n.delivery || n.delivery.pending || n.delivery.blocked || n.delivery.fault || n.delivery.expired)?
            `<small class="deliveryHint ${n.delivery?'hold':''}">${esc(deliveryState(n.delivery))}${n.delivery?.expired?' · 过期清理 '+n.delivery.expired+' 条':''}</small>`:''}
          ${page==='nodes' ? `<small class="nfMeta">${[n.name && n.id,n.group||n.machine?.chip,n.department].filter(Boolean).map(x=>'<span>'+esc(x)+'</span>').join(' · ')}</small>` : ''}
        </div></div>
      ${pill(nodeStatus(n))}
      <div class="roles" title="${esc(nodeAgentList(n,n.agents))}">${esc(nodeAgentList(n,n.agents.slice(0,2)) || '—')}${n.agents.length>2?' +'+(n.agents.length-2):''}</div>
      <div class="telemetry" data-label="CPU">${spark(n,'cpu','CPU')}</div>
      <div class="telemetry" data-label="内存">${spark(n,'memory','内存')}</div>
      <div class="slotcount" data-label="并发"><strong>${n.active}</strong> / ${n.slots}</div>
      ${page==='nodes'?nodeList.info(n):''}
      ${canOperate() && !n.setupPending && !n.maintenance && page==='overview' ?
        action(n.paused?'resume':'pause',n.id,n.paused?'恢复接单':'暂停接单') : action('node',n.id,'查看详情')}
    </div>`).join('')}</div>`;
}

function loadLink(node=''){
  if(!canOperate()||(node&&!executionId(node)))return '';
  return '<a class="exLink" data-load href="#load'+(node?'/'+encodeURIComponent(node):'')+'">'+icon('usage')+'负载分析</a>';
}

function nodeTools() {
  return `<div class="fleetTools">
    <span>设备可跨网络接入，只需能访问调度服务器的 HTTPS 地址。</span>
    <div class="tools">
      ${isAdmin()?action('endpoints','','接入地址'):''}
      ${isAdmin()&&!pool.demo?action('pendingEnrollments','all','接入待办'):''}
      ${connectionEntry()}${loadLink()}
      ${coverageEntry('Nodes')}
      ${canOperate()?'<a class="adLink" href="#agents">'+icon('agentsIcon')+'智能体目录</a>':''}
      ${canOperate()?button('lateList','','补传结果'):''}
      ${canOperate()?button('blueprints','','岗位方案'+(pool.blueprintSummary?.drift?' · '+pool.blueprintSummary.drift+' 项偏差':'')):''}
      ${isAdmin()?button('policy','','集群与分组策略'):''}
    </div>
    </div>`;
}

function nodeActions() {
  return canOperate() ? `<div class="toolbar">
      <strong id="batchSize" role="status"></strong>
      <button type="button" id="nfReview" class="batchOnly" hidden>查看已选</button>
      ${button('readiness','',icon('check')+'投产检查','readinessOpen')}
      ${button('clearBatch','','清空选择','simple batchOnly')}
      ${button('maintenance','',icon('events')+'维护检查','maintenanceOpen batchOnly')}
      ${isAdmin()?'<button type="button" class="batchOnly" id="cvBatch" data-action="coverageBatch">移出影响评估</button>':''}
      ${button('batchPause','','暂停接单','batchOnly')}
      ${button('batchResume','','恢复接单','batchOnly')}
      ${isAdmin()&&!pool.demo?button('workerUpdates','','升级 Worker','batchOnly'):''}
      ${button('batchCommand','','批量运维','primary batchOnly')}
    </div>`:'';
}

function nodeManagement() {
  const n = findNode(deviceId);
  const back = '<a href="#nodes" class="back">‹ 返回节点列表</a>';
  if (!n) return back + empty('未找到设备，请检查节点 ID 或刷新列表。'+connectionEntry(deviceId)+executionLink('Node',deviceId));
  const m = n.machine || {};
  const operations = canOperate() ?
    `<div class="tools">${button('impact',n.id,'任务追踪')}${n.setupPending?'':button('capacity',n.id,'并发上限')}
      ${button('maintenance',n.id,'维护检查','maintenanceOpen')}
      ${!n.maintenance ? button(n.paused?'resume':'pause',n.id,n.paused?'恢复接单':'暂停接单') : ''}
      ${isAdmin()?button('settings',n.id,'设备设置'):''}
      ${isAdmin() && !pool.demo && n.remoteId ? button('connect',n.id,'远程桌面选项'):''}
      ${button('command',n.id,'发起运维','primary')}</div>` : '';
  const tabIcons={summary:'events',location:'mapPin',enrollment:'plug',agents:'agentsIcon',power:'certShield',backups:'backupIcon',commands:'controls',jobs:'jobs'};
  const tabs = Object.entries(deviceTabs).filter(([key])=>deviceTabAllowed(key)).map(([id,label])=>
    `<a href="#nodes/${encodeURIComponent(n.id)}/${id}" ${id===deviceTab?'aria-current="page"':''}>${icon(tabIcons[id])}${label}</a>`).join('');
  const body = {
    summary:()=>deviceOverview(n,m),location:()=>devicePresence(n,true),enrollment:()=>deviceEnrollment(n),power:()=>powerPage(n,m),backups:()=>deviceBackups(n,m),
    commands:()=>'<div id="opSlot"></div>',
    jobs:()=>(canOperate()?'<p class="exLocalNote">以下为近期关联或指定本机的任务。核对每一次领取和换机记录，请查看上方「执行记录」。</p>':'')+
      jobTable(pool.jobs.filter(j=>actualNode(j)===n.id || j.pin===n.id))
  };
  return `<div class="rdDeviceLink">${back}${canOperate()?`<div class="exNodeLinks">
    ${isAdmin()&&canOpen('drive')&&!n.mock?button('deviceTransfer',n.id,icon('file')+'文件互传','readinessOpen'):''}
    ${connectionEntry(n.id)}${loadLink(n.id)}${executionLink('Node',n.id)}${button('readiness',n.id,icon('check')+'投产检查','readinessOpen')}</div>`:''}</div><section class="panel machine">
    <div class="machineTitle">
      <svg class="machinePic ${nodeStatus(n)}" aria-hidden="true"><use href="#mini"/></svg>
      <div><div class="tools"><h2>${esc(n.name || n.id)}</h2>${pill(nodeStatus(n))}</div>
        <p>${esc([n.name && n.id,n.department,n.group,n.mock && '模拟设备'].filter(Boolean).join(' · ') || m.hostname || '未分组')}</p>
      </div>${operations}
    </div>
    <div class="machineReadings">
      <div><p>芯片与核心</p><b>${val(m.chip)}${m.cores ? ' · '+esc(m.cores)+' 核' : ''}</b></div>
      <div><p>CPU 负载</p>${spark(n,'cpu','CPU')}</div>
      <div><p>内存占用${m.ramGB ? ' / '+formatDisk(m.ramGB) : ''}</p>${spark(n,'memory','内存')}</div>
      <div><p>磁盘可用</p><b>${formatDisk(m.diskFreeGB)}</b></div>
      <div><p>执行中 / 整机并发上限</p><b>${n.active} / ${n.slots}</b></div>
    </div>
    ${n.setupPending&&showEnrollment()?setupBanner(n):dispatchPending(n)}
    <div class="deviceTabs" role="navigation" aria-label="设备管理">${tabs}</div>
  </section>
  ${outageEntry(n.id)}
  ${alertStrip(n.id)}
  ${deviceTab==='agents'?'':`<section class="deviceBody">${body[deviceTab]()}</section>`}`;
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
// Use the same per-member assessment as the capacity page. Counting the
// discovered IDs would include agents with no grant, or no free slots.
function agentDetection(n){
  const agents=n.machine?.agents;
  if(!Array.isArray(agents))return null;
  if(!$('#warning').hidden)return {total:agents.length,ready:'待同步'};
  const states=agents.map(a=>connectionCapacity(n,a.id,a).state);
  const ready=states.filter(s=>s==='ready').length;
  return {total:agents.length,ready:states.includes('unverified')?'待确认':ready};
}
function startupView(n,m){
  if(!canOperate()||pool.demo)return '';
  const states={ready:'已配置，运行中',missing:'未安装',disabled:'已停用',stopped:'未运行',mismatch:'启动配置不匹配',unknown:'待确认'};
  const remote={running:'运行中',installed:'已安装，未运行',missing:'未安装',unknown:'待确认'};
  const record=m.startup;
  const stale=!n.online||!$('#warning').hidden||!m.checkedAt||Math.abs(pool.now-m.checkedAt)>=90000;
  const value=(key,labels)=>{
    const code=record?.[key];
    if(!code)return '未上报';
    if(stale)return '待重新检测';
    return Object.hasOwn(labels,code)?labels[code]:'待确认';
  };
  const message=!record?'请升级执行机并刷新设备信息。':stale?'上次探测已过期，等待设备重新上报。':
    '登录启动需要用户进入 macOS。RustDesk 显示客户端进程状态，远控需另行授权。';
  return `<section class="panel inset" id="nodeStartup"><h2>登录自启与远程桌面</h2>
    ${infoRows({'执行机 Worker':value('worker',states),'OpenClaw 网关':value('gateway',states),'RustDesk':value('remote',remote)})}
    <p>${message}</p><p>在这台 Mac 的执行机包中双击「管理自启.command」，核对登录启动设置。</p>
  </section>`;
}
function addressStatus(p){
  if(!p.addressLookup)return '升级 Worker 至 rc.71 后可查询';
  if(p.resolving)return '正在查询…';
  if(p.addressFailed)return p.addressHours?'地址查询失败，将自动重试':'地址暂时无法解析，请稍后重试';
  return '待查询';
}
function devicePresence(n,full=false){
  if(!isAdmin())return '';
  const p=n.presence,fix=p?.fix,live=p&&n.online&&pool.now-p.at<20000;
  const ip=p?.addresses?.[0],lan=ip&&/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(ip);
  const ipType=lan?'局域网 IPv4':ip?.includes(':')?'IPv6':'IPv4';
  const states={denied:'未允许定位',restricted:'系统限制定位',permission:'等待本机授权',servicesOff:'系统定位服务已关闭',
    helperError:'定位组件无法启动',storage:'定位文件异常',timeout:'获取位置超时',unavailable:'暂时无法确定位置',
    waiting:'等待系统定位',locating:'正在定位',ready:'已获取位置',off:'本机已关闭'};
  const busy=p?.requested||p?.resolving||p?.native==='locating';
  const status=p?.resolving?'正在查询参考地址':p?.requested?'已提交刷新，等待设备回应':states[p?.native]||(!p?'等待心跳':'需要更新 Worker');
  const rows={
    '设备 IP':ip?ip+'（'+ipType+'）':(p?.hidden?'设备已关闭 IP 上报':p?.addresses?'未检测到物理网卡地址':p?'等待 Worker 上报':'等待设备上线'),
    '安装位置':n.site||'未填写',
    ...(fix?{'参考地址':fix.address||addressStatus(p)}:{}),
    ...(p?.addressHours!=null?{'地址更新':p.addressHours?'每 '+p.addressHours+' 小时 · 位置变化时提前查询':'仅手动'}:{}),
    ...(fix?.addressUpdated?{'地址查询时间':date(fix.addressUpdated)}:{}),
    ...(!fix&&p?.region?{'网段推测地区':p.region}:{}),
    '自动定位':p?.automatic===false?'本机已关闭':p?.automatic?'已开启':'未上报',
    'macOS 定位':status,
    ...(fix?{[p.native?'纬度 / 经度':'旧版定位记录']:fix.lat.toFixed(3)+'，'+fix.lon.toFixed(3),
        '定位精度':'约 '+fix.accuracy.toLocaleString('zh-CN')+' 米','采集时间':date(fix.at),'失效时间':date(fix.at+86400000)}:{}),
    ...(p?{'最近上报':date(p.at)}:{})
  };
  const help=!live?'设备恢复连接后会自动更新。':!p.native?'请升级到 rc.70 或更高版本的独立 Worker。':
    p.automatic===false?'请在执行机控制台开启自动定位。':
    ['denied','permission','servicesOff','restricted'].includes(p.native)?'请在这台 Mac 的「系统设置 → 隐私与安全性 → 定位服务」允许 ClawPool Location，再刷新定位。':
    ['helperError','storage'].includes(p.native)?'请检查 Mac 登录会话、安装目录权限和系统对定位组件的提示。':
    'Worker 运行期间每小时定位一次，位置保留 24 小时。';
  return `<section class="panel inset devicePresence">
    <div class="tools"><h2>网络与位置</h2>${full?'':`<a href="#nodes/${esc(n.id)}/location">查看详情 ›</a>`}</div>
    <p class="netStamp">${live?'最近心跳':'上次记录 · 非实时'} · 仅管理员可见</p>
    ${infoRows(rows)}
    ${fix?.address?'<p>地址由 Apple 地图根据坐标推算，具体楼栋和工位请核对安装位置。</p>':''}
    <p>${help}</p>
    ${full&&p?.addressLookup?'<p>在执行机控制台「文件与网络 → 网络与位置」可设置参考地址更新。查询时，执行机将三位小数的坐标提交给 Apple 地图。</p>':''}
    ${p?.panel==='manual'?'<p class="notice">本机控制台未同步，请用最新版首次启用包修复。</p>':''}
    <div class="tools presenceActions">
      ${live&&p.addressLookup&&fix&&!fix.address&&!busy?
        `<button type="button" class="simple" data-action="deviceAddress" data-id="${esc(n.id)}" data-at="${fix.at}">用 Apple 地图查地址</button>`:''}
      ${live&&p.native&&p.automatic&&!busy?action('deviceLocate',n.id,'刷新定位'):''}
      ${action('deviceSite',n.id,n.site?'编辑安装位置':'填写安装位置')}
      ${full&&!pool.demo?action('ipRegions',n.id,'设置网段地区'):''}
    </div>
    ${full?'<p>未获取系统位置时，可根据企业配置的局域网网段推测地区。多处办公室使用相同网段时，请单独填写安装位置。</p>':''}
  </section>`;
}
function editRegions(){
  const {revision,rules}=pool.networkRegions;
  edit('设置网段地区',`<p>对所有设备生效。每行填写一个私网 IPv4 网段和地区，匹配时优先使用范围最小的网段。清空后保存可删除全部规则。</p>
    <label>网段和地区<textarea name="rules" rows="6" placeholder="192.168.50.0/24 上海办公室">\n${esc(rules.join('\n'))}</textarea></label>
    <p>只在调度端匹配，不向外部发送设备 IP。此结果仅供参考。</p>`,'保存规则',async data=>{
    await request('network-regions',{revision,rules:data.get('rules').split(/\r?\n/).map(x=>x.trim()).filter(Boolean)});
    return '网段地区已更新';
  });
}

function editDeviceSite(n){
  const revision=n.siteRevision;
  edit('设备安装位置',`<p>${esc(n.name||n.id)} · ${esc(n.id)}</p>
    <label>安装位置<input name="site" maxlength="96" autocomplete="off" placeholder="例如 上海办公室 · 三层 A 区 08 号机柜" value="${esc(n.site||'')}"></label>
    <p>用于标记办公室、机房或工位。留空保存即可清除，不影响执行机定位。</p>`,'保存位置',async data=>{
    const site=data.get('site').trim();
    if(invalidSearchText(site,96))throw Error('请填写地点，不要输入凭据。');
    if(!operationOnline()||!isAdmin()||findNode(n.id)?.siteRevision!==revision)throw Error('设备状态已变化，请刷新后重试。');
    await request(endpoint('nodes',n.id,'site'),{site,revision});
    return site?'安装位置已保存':'安装位置已清除';
  });
}

function deviceOverview(n,m) {
  const detection=canOperate()?agentDetection(n):null;
  const settings = infoRows({
    '主机名称':m.hostname,'接入方式':transportLabel(n),'操作系统':m.os,'设备指纹':m.fingerprint,'标签':n.tags.join('、'),
    '上次心跳':n.lastSeen && date(n.lastSeen),'上次探测':m.checkedAt && date(m.checkedAt)
  });
  const remote = !isAdmin() ? '' : `<section class="panel inset">
    <h2>RustDesk 远程桌面</h2>
    ${pool.demo ? '<p>正式环境可为节点绑定 RustDesk ID。即使 Worker 离线，也可尝试通过独立的 RustDesk 客户端连接。</p>' :
      `<p>${n.remoteId ? '已绑定 ID '+esc(n.remoteId)+'。巡检连接会记录原因并尝试打开本机 RustDesk。' : '请先在目标设备启动 RustDesk 并确认 ID。'}</p>
      <div class="tools">
        ${n.remoteId ? `<button type="button" class="primary" data-action="remoteQuick" data-id="${esc(n.id)}" data-peer="${esc(n.remoteId)}">连接 · 例行巡检</button>${button('connect',n.id,'填写其他原因')}` : ''}
        ${button('remote',n.id,n.remoteId?'更改或解绑':'绑定 ID')}
      </div>
      <details class="rdHelp" data-node="${esc(n.id)}"><summary>如何让受管 Mac 无需逐次点击接受？</summary>
        <ol><li>经设备负责人授权，在被控 Mac 的 RustDesk「设置 → 安全 → 密码」中为本机设置独立固定密码，选择「只允许密码访问」和「使用固定密码」。</li>
        <li>在受信任的管理电脑上首次连接时，仅在 RustDesk 内输入该密码并勾选「记住密码」。不要在 ClawPool 填写密码。</li>
        <li>日后点击巡检连接即可尝试打开客户端。浏览器、双重认证和 macOS 权限仍可能要求确认。撤销时在被控端改回「只允许点击访问」，断开会话并清除或更换固定密码。</li></ol>
      </details>`}
    </section>`;
  const managed = m.managed ? '已允许受控写入' : m.managed===false ? '仅探测' : '未上报';
  return `<div class="overviewGrid"><div>
    <section class="panel inset">
      <div class="tools"><h2>OpenClaw 健康状态</h2><div class="tools">${isAdmin()&&!pool.demo?`<a href="#remote/${esc(n.id)}">${icon('controls')}远程管理</a><a href="#management/configuration/${esc(n.id)}">${icon('settingsGear')}设备配置</a>`:''}${toolsFor(n,'probe','刷新设备信息')}</div></div>
      ${!n.online ? '<p class="notice">节点离线，下方是最后一次上报的数据。</p>' : ''}
      ${m.error?`<p class="notice">${esc(m.error)}</p>`:''}
      ${infoRows({'OpenClaw 版本':m.version || '未上报','Worker 版本':n.workerVersion || '未上报','网关':typeof m.gateway==='boolean' ? m.gateway?'可达':'不可达':'未上报',
        '默认模型':m.model,'运维权限':managed,'本机默认并发':String(n.localSlots || n.slots),
        ...(canOperate()?{'本机授权上限':dispatchCeiling(n),'单机并发目标':n.cap??'跟随本机默认'}:{}),
        '自动降载':n.autoThrottle?'已开启':'未开启','参与调度':nodeAgentList(n,n.agents),
        ...(detection?{'智能体检测':`发现 ${detection.total} 个 · 当前可接单 ${detection.ready}`}:{})})}
      <div class="tools">${toolsFor(n,'gateway.start','启动网关')}${toolsFor(n,'gateway.restart','重启网关')}
        ${toolsFor(n,'gateway.stop','停止网关')}${toolsFor(n,'model.set','设置模型')}${toolsFor(n,'upgrade','升级 OpenClaw')}</div>
    </section>${startupView(n,m)}${remote}</div>
    <div>${devicePresence(n)}<section class="panel inset">
      <div class="tools"><h2>设备信息</h2>${isAdmin() && validFingerprint(m.fingerprint) ? action('copyFingerprint',n.id,'复制指纹') : ''}</div>${settings}
      ${!pool.demo&&canOperate()?`<p>${esc(transportNote(n))}</p>
        <div class="tools">${button('workerConsole',n.id,icon('workerIcon')+'执行机控制台打开方式')}
          ${showEnrollment()?'<a href="#certificates">'+icon('certShield')+'核对入口证书</a>':''}</div>`:''}
      ${isAdmin()&&!pool.demo?`<div class="tools">${button('workerUpdates',n.id,icon('updateIcon')+'Worker 版本与升级')}</div>`:''}
      ${showEnrollment()?`<a class="neSummary" href="#nodes/${esc(n.id)}/enrollment">核对接入配置与调度限制 ›</a>`:''}
      ${delegationOverview(n)}
      ${canOperate()&&!m.delegation ? '<p>设备本机设置 WORKER_MANAGED=1 才能执行 OpenClaw 写操作。可用模型、技能、升级版本和允许解绑的智能体分别由 WORKER_MODELS、WORKER_SKILLS、WORKER_UPGRADES 和 WORKER_REMOVABLE 控制。</p>' : ''}
      ${isAdmin() && !pool.demo && n.dynamic && !n.active && (!n.online || n.paused) ?
        action('revoke',n.id,'注销设备') : ''}
    </section>${deliveryView(n)}${nodeUsage(n.usage)}</div></div>`;
}


// Cache the original receipt together with this registration’s current revision,
// then compare it with each fresh heartbeat and the server's effective policy.
let enrollmentView=null;
async function loadIssuedSettings(view){
  const {id,generation}=view;
  const current=()=>enrollmentView===view && pool&&showEnrollment()&&deviceId===id&&
    deviceTab==='enrollment'&&!!findNode(id)&&pool.enrollmentRefs?.[id]===generation;
  try{
    const data=await request(endpoint('nodes',id,'enrollment'));
    if(!current())return;
    const list=v=>Array.isArray(v)&&v.length<=256&&v.every(x=>typeof x==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(x));
    const e=data?.expected,adjustment=data?.adjustment;
    const valid=v=>v===null||list(v?.agents)&&v.agents.length&&list(v.tags)&&Number.isInteger(v.slots)&&v.slots>=1&&v.slots<=64;
    if(data?.id!==id||data.generation!==generation||!Number.isSafeInteger(data.seq)||data.seq<1||
      !Number.isSafeInteger(data.createdAt)||data.createdAt<1||typeof data.actor!=='string'||
      !valid(e)||(adjustment?.revision??0)!==view.revision||
      (adjustment&&(!valid(adjustment.expected)||typeof adjustment.actor!=='string'||!Number.isSafeInteger(adjustment.at))))
      throw Error('无法确认签发记录');
    view.receipt=data;
  }catch(error){
    if(!current())return;
    view.failed=true;
    view.missing=error.status===404;
  }
  render();
}
// The inventory comes from this Mac only. A heartbeat may change the roster while
// a dialog is open, so compare the decision inputs without rebuilding the form.
function setupIssue(n){
  if(!n?.setupPending||!pool.enrollmentRefs?.[n.id])return '登记状态已变化，请重新核对设备。';
  if(!n.online||!operationOnline())return '连接中断，请等待设备恢复在线。';
  const m=n.machine;
  if(!m?.checkedAt||Math.abs(pool.now-m.checkedAt)>=90000)return '等待这台 Mac 回传最新清单。';
  if(m.inventoryOverflow)return '智能体清单不完整，请先在这台 Mac 核对 OpenClaw 清单并重新探测。';
  if(!m.agents?.length)return '尚未发现智能体，请检查本机 OpenClaw 并等待下一次探测。';
  if(new Set(m.agents.map(a=>a.id)).size!==m.agents.length)return '本机存在重复的智能体 ID，请先核对 OpenClaw 配置。';
  return '';
}
function setupBanner(n){
  const members=n.machine?.agents||[],issue=setupIssue(n);
  const granted=members.filter(a=>n.reportedAgents.includes(a.id)).length;
  return `<div class="setupBanner">
    <div><strong>待勾选接单设置</strong><p>${esc(issue||('本机发现 '+members.length+' 个智能体，其中 '+granted+' 个已获授权。确认前不会派发任务。'))}</p></div>
    ${issue?button('setupRefresh',n.id,'重新检查'):button('commission',n.id,'勾选接单设置','primary')}
  </div>`;
}
function commissionEditor(n){
  const issue=setupIssue(n);
  if(issue)return toast(issue);
  const id=n.id, generation=pool.enrollmentRefs[id],members=n.machine.agents;
  const signature=node=>JSON.stringify([node.machine.fingerprint,node.name,node.group,node.department,
    node.machine.agents.map(a=>[a.id,a.name,a.model||node.machine.model]).sort(([a],[b])=>a.localeCompare(b)),
    [...node.reportedAgents].sort(),node.localSlots,dispatchCeiling(node),node.machine.delegation?.agents,node.machine.delegation?.slots]);
  const initial=signature(n),granted=new Set(n.reportedAgents),ceiling=dispatchCeiling(n);
  const choices=members.map(a=>{
    const label=agentWithId(a.name,a.id);
    const model=a.model||n.machine.model||'模型未上报';
    const detail=[model,Array.isArray(a.skills)?a.skills.filter(s=>s.enabled&&s.eligible).length+' 项可用技能':'技能待核实'];
    return `<label class="tick setupChoice">
      <input type="checkbox" name="members" value="${esc(a.id)}">
      <span><b>${esc(label)}</b><small>${esc(detail.join(' · '))}</small></span>
      <small class="${granted.has(a.id)?'granted':'request'}">${granted.has(a.id)?'本机已允许':'待本机放行'}</small></label>`;
  });
  const options=Array.from({length:64},(_,i)=>{
    const v=i+1, note=v===n.localSlots?' · 本机默认':v===ceiling?' · 本机授权上限':v>ceiling?' · 待本机放行':'';
    return option(v,v+' 个任务'+note);
  });
  edit('勾选接单设置',`<div class="setupIdentity"><strong>${esc(n.name||id)}</strong>
    <small>${esc([n.name&&id,n.machine.hostname,n.machine.chip,n.machine.ramGB&&formatDisk(n.machine.ramGB)].filter(Boolean).join(' · '))}</small></div>
    <div class="setupSection">
      <div class="setupCount"><strong>本机智能体</strong><span id="setupCount"></span></div>
      <input type="search" id="setupFilter" placeholder="搜索名称、ID 或模型" aria-label="搜索本机智能体" autocomplete="off">
      <div class="setupList" role="group" aria-label="允许接单的智能体">${choices.join('')}
        <p id="setupEmpty" hidden>没有匹配的智能体</p></div>
      <div class="setupTools">${members.some(a=>granted.has(a.id))?'<button type="button" id="setupGranted" class="simple">选中本机已允许的成员</button>':''}
        <button type="button" id="setupClear" class="simple">清空选择</button></div>
    </div>
    <label>整机共享并发<select name="setupLimit">${options.join('')}</select></label>
    <p id="setupHint" aria-live="polite"></p>
    <p>仅保存勾选项。整机共享并发，接单仍受暂停、分组和集群策略限制。模型和技能沿用本机配置。</p>`,
    '确认接单范围',async data=>{
      const agents=data.getAll('members'),limit=Number(data.get('setupLimit'));
      if(!agents.length||agents.length>256||!agents.every(a=>members.some(m=>m.id===a)))throw Error('请勾选 1 至 256 个本机智能体。');
      const confirmed=current=>current&&!current.setupPending&&current.cap===limit&&
        current.allowedAgents?.length===agents.length&&agents.every(a=>current.allowedAgents.includes(a));
      // Re-read before writing. A previous submit or another administrator
      // may have completed this registration since the last state poll.
      if(!samePage()||!await refresh(false)||!samePage()||!operationOnline())
        throw Error('无法核对最新登记，未提交。请恢复连接后重试。');
      const current=findNode(id);
      if(confirmed(current))return '当前接单设置与选择一致，未重复提交。';
      if(setupIssue(current)||signature(current)!==initial)
        throw Error('设备状态、授权或清单已变化，请关闭并重新勾选。');
      const pending=agents.some(a=>!granted.has(a))||limit>ceiling;
      try{
        await request(endpoint('nodes',id,'commission'),{generation,agents,limit});
      }catch(e){
        if(e.status&&e.status<500&&e.status!==409)throw e;
        if(samePage()&&await refresh(false)&&samePage()&&confirmed(findNode(id)))
          return '已核实接单设置与选择一致，请核对调度生效范围。';
        throw Error(e.status===409?'登记或智能体清单已变化，请关闭后重新核对。':'未收到确认。请先核对接入配置，系统不会自动重发。');
      }
      return pending?'已保存，部分目标尚待授权。请查看接入配置。':'已保存接单设置，请核对调度生效范围';
    });
  const owner=activeToken,path=location.hash,filter=$('#setupFilter');
  const samePage=()=>pool&&owner===activeToken&&owner===sessionStorage.getItem(tokenKey)&&path===location.hash&&
    showEnrollment()&&editor.open&&$('#setupFilter')===filter&&generation===pool.enrollmentRefs?.[id];
  const rows=Array.from(document.querySelectorAll('#fields .setupChoice'));
  const boxes=rows.map(row=>row.querySelector('input')),limit=editForm.elements.setupLimit;
  limit.value=String(n.localSlots);
  const update=()=>{
    const selected=boxes.filter(box=>box.checked),waiting=selected.filter(box=>!granted.has(box.value));
    const above=Number(limit.value)>ceiling;
    const reasons=[waiting.length&&waiting.length+' 个智能体',above&&'并发 '+limit.value].filter(Boolean);
    const hidden=rows.filter((row,i)=>row.hidden&&boxes[i].checked).length;
    $('#setupCount').textContent='已选 '+selected.length+' / '+boxes.length+(hidden?' · 筛选外已选 '+hidden:'');
    if($('#setupGranted')){
      $('#setupGranted').textContent=filter.value.trim()?'选中匹配且已允许的成员':'选中本机已允许的成员';
      $('#setupGranted').disabled=!rows.some((row,i)=>!row.hidden&&granted.has(boxes[i].value));
    }
    const hint=$('#setupHint');
    hint.classList.toggle('dispatchPending',!!reasons.length);
    const delegated=n.machine.managed&&n.machine.delegation;
    const next=delegated&&(waiting.length&&delegated.agents||above&&delegated.slots)?
      '保存后可在「扩展接单授权」核对托管项，其余请在执行机控制台放行。':'请在这台 Mac 的执行机控制台核对并放行。';
    hint.textContent=reasons.length?'已选中 '+(selected.length-waiting.length)+' 个已授权成员。'+reasons.join('、')+' 待放行。'+next:
      '本机默认并发 '+n.localSlots+'，已授权上限 '+ceiling+'。';
    $('#save').disabled=!selected.length||selected.length>256;
  };
  filter.oninput=event=>{
    const q=event.target.value.trim().toLowerCase();
    rows.forEach((row,i)=>row.hidden=![members[i].name,members[i].id,members[i].model||n.machine.model].join(' ').toLowerCase().includes(q));
    $('#setupEmpty').hidden=rows.some(row=>!row.hidden);
    update();
  };
  filter.onkeydown=e=>{if(e.key==='Enter')e.preventDefault()};
  if($('#setupGranted'))$('#setupGranted').onclick=()=>{
    rows.forEach((row,i)=>{if(!row.hidden&&granted.has(boxes[i].value))boxes[i].checked=true;});
    update();
  };
  $('#setupClear').onclick=()=>{
    filter.value='';
    rows.forEach((row,i)=>{row.hidden=false;boxes[i].checked=false;});
    $('#setupEmpty').hidden=true;
    update();
  };
  for(const box of boxes)box.onchange=update;
  limit.onchange=update;
  update();
}

const expectationKeys=['agents','tags','slots'];
const expectationNames={agents:'智能体',tags:'标签',slots:'默认并发'};
const enrollmentReport=n=>({agents:n.reportedAgents,tags:n.tags,slots:n.localSlots});
const expectationChanges=(expected,actual)=>expectationKeys.filter(k=>!expected||(k==='slots'?
  expected.slots!==actual.slots:expected[k].length!==actual[k].length||expected[k].some(x=>!actual[k].includes(x))));
const enrollmentRevision=id=>Object.hasOwn(pool.enrollmentRevisions??{},id)?pool.enrollmentRevisions[id]:0;
function expectationEditor(n,reset){
  const {id}=n,view=enrollmentView,record=view?.receipt;
  const valid=()=>pool&&showEnrollment()&&deviceTab==='enrollment'&&deviceId===id&&operationOnline()&&
    view===enrollmentView&&record?.id===id&&record.generation===pool.enrollmentRefs?.[id]&&
    view.revision===enrollmentRevision(id)&&findNode(id)?.online&&!findNode(id).setupPending;
  if(!record||!valid())return toast('请等待当前登记和新心跳核对完成。');
  const reported=enrollmentReport(n),prior=record.adjustment?.expected??record.expected;
  const changes=expectationChanges(prior,reported);
  if(reset?!record.adjustment?.expected:!changes.length)return toast('预期已变化，请刷新后重试。');
  const fields=reset?expectationChanges(record.expected,prior):changes;
  const target=reset?record.expected:reported;
  const show=(value,key)=>!value?'未设置':key==='slots'?value.slots+' 个任务':
    (key==='agents'?nodeAgentList(n,value.agents):value.tags.join('、'))||'无';
  const title=reset?'恢复签发预期':prior?'更新预期':'设置核对预期';
  const details=fields.map(k=>{
    const label=expectationNames[k];
    const heading=reset||!prior?`<strong>${label}</strong>`:
      `<label class="tick"><input type="checkbox" name="fields" value="${k}" checked>${label}</label>`;
    const delta=k!=='slots'&&prior&&target?[[k==='agents'?'新增智能体':'新增标签',target[k].filter(x=>!prior[k].includes(x))],
      [k==='agents'?'移出智能体':'移出标签',prior[k].filter(x=>!target[k].includes(x))]]
      .filter(([,ids])=>ids.length).map(([label,ids])=>`<small>${label} · ${esc(k==='agents'?nodeAgentList(n,ids):ids.join('、'))}</small>`).join(''):'';
    return `<section class="neChoice">${heading}
      ${infoRows({'当前预期':show(prior,k),[reset?'签发预期':'最近上报']:show(target,k)})}${delta}</section>`;
  }).join('');
  edit(title,`<div class="neConfirm"><b>${esc(n.name?n.name+' · '+id:id)}</b>
    <p>${reset?'恢复这台设备签发时的核对标准。':prior?'勾选要采用的上报项，未勾选的差异会继续提醒。':'将本次上报的三项配置作为后续核对标准。'}</p>
    ${details}<p>只更新本次登记的核对标准。原签发记录、接入凭据、Worker 配置和调度权限都保持不变。</p></div>`,
    reset?'确认恢复':'确认更新',async data=>{
      if(!valid()||expectationChanges(reported,enrollmentReport(findNode(id))).length)
        throw Error('上报或登记已变化，请关闭后重新核对。');
      const selected=reset?[]:prior?data.getAll('fields'):expectationKeys;
      if(!reset&&!selected.length)throw Error('请勾选需要更新的项目。');
      try{
        await request(endpoint('nodes',id,'enrollment/expectation'),{generation:record.generation,revision:view.revision,
          action:reset?'reset':'accept',fields:selected,reported});
      }catch(e){
        if(e.status===409&&view===enrollmentView){enrollmentView=null;await refresh(false);}
        throw e;
      }
      if(view===enrollmentView)enrollmentView=null;
      return reset?'已恢复签发预期':'已更新本机核对预期，接单权限保持不变';
    });
  if(!reset&&prior)$('#fields').oninput=()=>{$('#save').disabled=!$('#fields input[name=fields]:checked');};
}

function deviceEnrollment(n){
  if(!showEnrollment())return '';
  const id=n.id;
  const generation=Object.hasOwn(pool.enrollmentRefs??{},id)?pool.enrollmentRefs[id]:null;
  const revision=enrollmentRevision(id);
  if(generation&&(enrollmentView?.id!==id||enrollmentView.generation!==generation||enrollmentView.revision!==revision)){
    enrollmentView={id,generation,revision};
    void loadIssuedSettings(enrollmentView);
  }
  const record=generation?enrollmentView?.receipt:null,adjusted=record?.adjustment?.expected;
  const expected=adjusted??record?.expected;
  const unset=record?.discover?'连接后选择':!n.dynamic?'静态配置':!generation||enrollmentView.missing?'未留存':enrollmentView.failed?'读取失败':!record?'读取中…':'未填写';
  const reported=n.reportedAgents, agents=ids=>nodeAgentList(n,ids)||'无';
  const restricted=n.setupPending?[]:reported.filter(x=>!n.agents.includes(x));
  const discovered=(n.machine?.agents??[]).map(a=>a.id).filter(x=>!reported.includes(x));
  const stale=!n.online||!$('#warning').hidden;
  const missing=(n.allowedAgents||[]).filter(id=>!reported.includes(id)&&!discovered.includes(id));
  const pending=pendingMembers(n);
  const changes=expected?expectationChanges(expected,enrollmentReport(n)):[];
  const source=adjusted?'当前预期':'签发预期';
  const msg=!expected?'':changes.length?changes.map(k=>expectationNames[k]).join('、')+'与'+source+'不同':'三项上报与'+source+'一致';
  const canAlign=record&&!stale&&!n.setupPending&&reported.length&&!n.mock;
  const original=adjusted?`<details class="neOriginal"><summary>查看原签发预期</summary>
    ${record.expected?infoRows({'智能体 ID':record.expected.agents.join('、'),'能力标签':record.expected.tags.join('、')||'无','默认并发':record.expected.slots}):esc(unset)}
    </details><p>${esc(record.adjustment.actor)} · ${esc(date(record.adjustment.at))} 更新</p>`:
    '<p>原签发记录只读。更新预期仅影响这台设备的差异核对。</p>';
  const block=(title,fields,side='')=>`<section class="neStage"><h3>${title}</h3>${infoRows(fields)}${side}</section>`;
  const labelPolicy=rule=>rule?[
    rule.maxSlots!=null?'并发 ≤ '+rule.maxSlots:null,
    rule.allowedAgents!=null?'仅允许 '+agents(rule.allowedAgents):null,
    rule.autoThrottle?'自动降载':null
  ].filter(Boolean).join(' · ')||'不额外限制':'未设置';
  const policy=key=>Object.hasOwn(pool.policies??{},key)?pool.policies[key]:null;
  const layers=[n.cap??n.localSlots,policy('*')?.maxSlots,policy(n.group)?.maxSlots].filter(x=>Number.isInteger(x));
  const throttle=n.slots<Math.min(dispatchCeiling(n),...layers);
  const history=record?`第 ${record.seq} 批 · ${date(record.createdAt)} · ${record.actor}`:
    !n.dynamic?'静态登记未使用接入批次。':!generation||enrollmentView.missing?'该登记缺少可关联的签发批次。':
    enrollmentView.failed?'签发记录暂时无法核实，请重新读取。':'正在核对本次登记…';
  const schedule=stale?'等待新心跳':n.setupPending?'待管理员勾选':n.paused?'已暂停派单':n.maintenance?'维护中':
    !n.agents.length?'暂无可调度成员':!n.ready?'设备未就绪':`空闲并发 ${n.freeSlots}`;
  const target=n.cap??n.localSlots;
  const limited=target>n.slots;
  const blocked=n.setupPending||stale?[]:[
    pending.length&&pending.length+' 个成员待授权',
    missing.length&&missing.length+' 个指定成员未上报',
    n.cap>dispatchCeiling(n)&&'并发目标超过本机授权',
    limited&&policy('*')?.maxSlots===n.slots&&'集群限制并发',
    limited&&policy(n.group)?.maxSlots===n.slots&&'分组限制并发',
    limited&&throttle&&'动态策略限制并发'
  ].filter(Boolean);
  return `<div id="nodeEnrollment">
    <section class="panel inset">
      <div class="tools"><h2>接入配置 · ${esc(id)}</h2>
        ${generation&&enrollmentView.failed?button('enrollmentRetry',id,'重新读取'):''}
        ${button('nodeBatch',id,'接入批次')}</div>
      <p class="neHistory">${esc(history)}</p>
      ${stale?'<p class="notice">设备离线或同步中断，以下为上次收到的数据。</p>':''}
      <div class="neResolve">
        ${msg?`<p class="neCompare ${changes.length||stale?'neDiff':''}">${stale?'上次记录 · ':''}${esc(msg)}</p>`:''}
        ${canAlign&&(changes.length||!expected)?button('enrollmentAlign',id,expected?'更新预期':'设置核对预期','primary'):''}
        ${canAlign&&adjusted?button('enrollmentReset',id,'恢复签发预期'):''}
      </div>
      ${canAlign&&changes.length?'<p class="neHelp">若上报符合实际，更新预期即可。若有误，请先核对执行机授权。更新预期不会改变接单范围。</p>':''}
      <div class="neStages">
        ${block(source,{
          '智能体 ID':expected?.agents.join('、')??unset,
          '能力标签':expected?expected.tags.join('、')||'无':unset,
          '并发上限':expected?.slots??unset
        },original)}
        ${block('最近心跳',{
          '上报智能体':agents(reported),'能力标签':n.tags.join('、')||'无','本机默认并发':n.localSlots,'本机授权上限':dispatchCeiling(n)
        },`<p>${esc(date(n.lastSeen))}</p>`)}
        ${block('调度生效范围',{
          '可调度范围':agents(n.agents),'策略排除':agents(restricted),
          ...(pending.length?{'待授权':agents(pending)}:{}),...(missing.length?{'未上报':agents(missing)}:{}),
          '生效上限':n.setupPending?'待确认':n.slots+(limited?'（目标 '+target+'）':'')
        },`<p>${esc(schedule)} · 具体任务还需满足技能和权限要求。</p>`)}
      </div>
      <div class="neApply" ${blocked.length?'':'hidden'}>
        <strong>${esc(blocked.join(' · '))}</strong>
        ${missing.length?'<p>请核对本机 OpenClaw 清单与设备指定名单。修改签发预期不会启用未上报的成员。</p>':''}
        ${limited?'<p>实际并发取设备授权、单机目标、分组与集群策略等限制中的较小值。</p>':''}
      </div>
    </section>
    <div class="overviewGrid">
      <section class="panel inset">
        <h2>控制端策略</h2>
        ${infoRows({'部门':n.department||'未设置','设备分组':n.group||'未分组',
          '单机智能体':n.setupPending?'待勾选':n.allowedAgents===null?'不额外限制':agents(n.allowedAgents),
          '单机并发目标':n.cap??'跟随本机默认','分组策略':n.group?labelPolicy(policy(n.group)):'未分组',
          '集群策略':labelPolicy(policy('*')),
          '自动降载':n.autoThrottle?(throttle?'已降低上限':'已开启'):'未开启'})}
        <div class="tools">
          ${button('settings',id,'编辑设备设置',n.setupPending?'':'primary')}${n.setupPending?'':button('capacity',id,'调整并发')}${button('policy','','集群与分组策略')}
          <a href="#nodes/${esc(id)}/agents">管理智能体 ›</a>
        </div>
        <p>本机授权、设备和分组策略、集群限制以及智能体暂停状态共同决定派单范围。修改仅影响后续派单。</p>
      </section>
      <section class="panel inset">
        <div class="tools"><h2>执行机本地设置</h2>
          ${button('workerConsole',id,icon('workerIcon')+'执行机控制台打开方式')}</div>
        ${infoRows({'Worker 版本':n.workerVersion||'未上报','接入方式':transportLabel(n),
          '文件交接':n.machine?.acceptsAttachments?'支持附件和产出文件':pool.demo?'演示环境仅文本':'仅文本，需更新并重载 Worker','公布入口':pool.workerUrl||'未公布',
          '仅探测到':agents(discovered),'待本机放行':agents(pending),
          '新增智能体':n.machine?.followAgents===true?'自动跟随 OpenClaw，仅授权派单':n.machine?.followAgents===false?'手动选择':'未上报'})}
        ${n.setupPending?'':delegationOverview(n)}
        <p>${esc(transportNote(n))}</p>
        <a class="neSummary" href="#certificates">${icon('certShield')}核对入口证书与设备范围</a>
        <p>「仅探测到」指 OpenClaw 有记录但本机未上报为接单成员的智能体。公布入口是调度端当前的地址，签发记录未保存原地址和证书。</p>
        <p>可在「管理智能体」中选中成员，加入接单范围。自动跟随仍受指定名单和策略限制，不授予运维权限。</p>
        <details class="neHelp"><summary>放行与重载说明</summary>
          <p>${esc(workerGrantHint(n))}</p>
          <p>未用本机配置文件启动的 Worker 需先排空任务，再用该文件重载服务。迁移同一调度端的入口请用「配置执行机.command」。</p>
        </details>
      </section>
    </div>
  </div>`;
}

function deviceBackups(n,m) {
  return `<div class="panel inset">
    <div class="tools"><h2>主配置备份</h2>${toolsFor(n,'backup','备份主配置')}</div>
    <p>备份和恢复仅涉及本机 OpenClaw 主配置。恢复前请先保留当前配置。</p>
    ${(m.backups || []).map(b=>`<div class="entry"><span>${esc(b)}</span>${toolsFor(n,'restore','恢复此配置',b)}</div>`).join('') || '<p>未收到可恢复的备份记录。</p>'}
  </div>`;
}



const delegationNames={create:'创建智能体',agents:'追加成员授权',slots:'提高并发授权',
  models:'选择本机模型',skills:'已安装技能',upgrades:'官方稳定版升级'};
const managementHow='在目标 Mac 打开「执行机控制台.command」，进入「调度端托管 → 编辑托管范围」，仅开启需要的项目。';
const canExtend=()=>isAdmin()&&!pool.demo;
const extendTool=(n,label,preset='')=>canExtend()&&!n.setupPending?toolsFor(n,'dispatch.extend',label,preset):'';
function delegationOverview(n){
  if(!canExtend())return '';
  const delegation=n.machine?.delegation;
  const granted=Object.entries(delegationNames).filter(([k])=>delegation?.[k]).map(([,v])=>v);
  const managed=n.machine?.managed;
  const status=!managed?'本机尚未启用受控管理。':!delegation?'尚未收到托管范围，请核对 Worker 版本及最新心跳。':
    !granted.length?'未开启托管，沿用本机固定授权。':'已托管 · '+granted.join('、');
  return `<div class="dgSummary"><strong>调度端托管</strong>
    <p>${esc(status)}</p>
    ${delegation?`<p>本机明确授权 ${delegation.allowedAgents.length} 个成员 · 并发上限 ${dispatchCeiling(n)}</p>`:''}
    <div class="tools">${toolsFor(n,'agent.add','添加智能体')}${extendTool(n,'扩展接单授权')}</div>
    <p>${managementHow} 可随时在本机关闭。</p></div>`;
}

const dispatchCeiling=n=>n.slotCeiling??n.localSlots??n.slots;
const workerGrantHint=n=>canExtend()&&(n.machine?.delegation?.agents||n.machine?.delegation?.slots)?
  '已托管的项目可在调度端通过「扩展接单授权」放行。未托管的项目仍需在执行机控制台确认。':(n.slotCeiling==null?'旧版 Worker 请先排空任务，升级至 RC62 或更高版本并重载。':'')+
  '心跳同步后，在执行机打开「执行机控制台.command」核对并保存。RC62 起通过本机配置启动的 Worker 可自动加载接单授权，无需重启。下一轮探测和心跳后核对生效范围。';
function pendingMembers(n,ids=n.allowedAgents){
  const active=new Set(n.reportedAgents),known=new Set(n.machine?.agents?.map(a=>a.id));
  return [...new Set(ids)].filter(id=>known.has(id)&&!active.has(id));
}
function dispatchPending(n){
  if(!canOperate()||pool.demo)return '';
  const pending=[],ceiling=dispatchCeiling(n),members=pendingMembers(n);
  if(n.cap>ceiling)pending.push(`并发目标 ${n.cap}（本机授权 ${ceiling}）`);
  if(members.length)pending.push(nodeAgentList(n,members.slice(0,2))+(members.length>2?' 等 '+members.length+' 个智能体':''));
  if(!pending.length)return '';
  return `<div class="dispatchPending"><strong>待本机放行</strong><span>${esc(pending.join(' · '))}</span>
    <p>${esc(workerGrantHint(n))}</p>
    ${extendTool(n,'扩展接单授权',':pending:')}</div>`;
}

function capacityEditor(n) {
  const ceiling=dispatchCeiling(n),max=isAdmin()&&!pool.demo?64:ceiling;
  edit('设置并发上限',`<p>${esc(n.id)} · 整机共享并发，所有智能体合计当前最多 ${n.slots} 个任务。</p>
    <p>本机默认 ${n.localSlots}，已授权控制端调整至 ${ceiling}。${max>ceiling?'管理员可先保存更高的目标。':''}</p>
    <label>单机调度上限（1–${max}）<input type="number" name="limit" min="1" max="${max}" inputmode="numeric"
      placeholder="留空跟随本机默认" value="${esc(n.cap ?? '')}"></label>
    <div id="capacityConsent" class="dispatchPending" hidden>
      <label class="tick"><input type="checkbox" name="defer">确认保存目标，超过本机授权的部分待本机放行</label>
      <p>保存后最多可调度至 ${ceiling}。${esc(workerGrantHint(n))}</p>
    </div>
    <p>留空恢复本机默认。分组、集群策略与自动降载可能进一步限制并发，现有任务会继续执行。</p>`,
    '保存上限',async d=>{
      const limit=d.get('limit')?Number(d.get('limit')):null,defer=limit>ceiling;
      const current=findNode(n.id);
      if(!canOperate()||!operationOnline()||!current||dispatchCeiling(current)!==ceiling)
        throw Error('连接或本机授权已变化，请刷新后重新核对');
      if(defer&&(!isAdmin()||pool.demo||!d.has('defer')))throw Error('超过本机授权，请由管理员确认保存目标');
      await request(endpoint('nodes',n.id,'capacity'),{limit,expected:n.cap,...(defer?{defer:true}:{})});
      return defer?'并发目标已保存，超出部分待本机放行':'并发上限已更新';
    });
  const {limit,defer}=editForm.elements;
  limit.oninput=()=>{
    const show=limit.valueAsNumber>ceiling&&limit.valueAsNumber<=max;
    $('#capacityConsent').hidden=!show;
    defer.checked=false;
    defer.required=show;
    $('#save').textContent=show?'保存待放行目标':'保存上限';
  };
  limit.oninput();
}
function nodeAgentLabels(nodes,activeOnly=false){
  const labels=new Map(),different=id=>id+'（各机名称不同）';
  for(const n of nodes){
    const names=new Map((n.machine?.agents??[]).map(a=>[a.id,a.name]));
    const ids=activeOnly?n.agents:new Set([...(n.reportedAgents??[]),...names.keys()]);
    for(const id of ids){
      const label=agentWithId(names.get(id),id);
      labels.set(id,labels.has(id)&&labels.get(id)!==label?different(id):label);
    }
  }
  return labels;
}
function agentChoices(nodes,notice='按 ID 保存，勾选不会扩大本机授权。'){
  const labels=nodeAgentLabels(nodes);
  if(!labels.size)return '';
  const items=Array.from(labels).slice(0,256).map(([id,label])=>
    `<label class="tick"><input type="checkbox" value="${esc(id)}">${esc(label)}</label>`).join('');
  return `<p>${esc(notice)}${labels.size>256?'仅列出前 256 项，其他 ID 可手动输入。':''}</p>
    <div class="picks neChoices">${items}</div>`;
}
function rules(data={},nodes=[data]) {
  return `<label>智能体范围<select name="scope">
    <option value="all">不额外限制</option>
    <option value="some" ${data.allowedAgents!=null?'selected':''}>仅允许指定 ID</option>
  </select></label>
  <div id="agentsField">
    <label>允许接单的智能体<input name="allowedAgents" value="${esc(data.allowedAgents?.join(', ') || '')}" placeholder="多个 ID 用逗号分隔"></label>
    ${agentChoices(nodes)}
  </div>
  <label class="tick"><input type="checkbox" name="autoThrottle" ${(data.localThrottle??data.autoThrottle)?'checked':''}>高负载时自动降低并发</label>
  <p>智能体须同时满足本机授权、单机、分组与集群规则。任一层开启自动降载都会生效。</p>`;
}
function bindAgentChoices(ids,root,signal){
  const boxes=root.querySelectorAll('.neChoices input');
  const sync=()=>{
    const selected=new Set(splitIds(ids.value));
    for(const box of boxes)box.checked=selected.has(box.value);
  };
  ids.addEventListener('input',sync,{signal});
  for(const box of boxes)box.addEventListener('change',()=>{
    const selected=new Set(splitIds(ids.value));
    if(box.checked)selected.add(box.value);
    else selected.delete(box.value);
    ids.value=[...selected].join(', ');
    ids.dispatchEvent(new Event('input',{bubbles:true}));
  },{signal});
  sync();
}
function bindScope() {
  const {scope,allowedAgents:ids}=editForm.elements;
  bindAgentChoices(ids,$('#agentsField'));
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
function checkedDepartmentInput(value){
  const id=value.trim(),teams=pool.organization?.departments||[];
  if(id&&!teams.some(d=>d.id===id)&&teams.some(d=>d.name===id))
    throw Error('填写的是部门显示名，请从目录选择对应的部门标识。');
  return id;
}
function departmentChoices(){
  const rows=pool.organization?.departments?.filter(d=>d.id&&!d.archived)??[];
  return rows.length?`<datalist id="orgDepartmentChoices">${rows.map(d=>option(d.id,d.name)).join('')}</datalist>`:'';
}
async function previewMove(n,department){
  const impact=await request(endpoint('nodes',n.id,'settings/preview'),{department});
  if(!editor.open||!isAdmin()||!operationOnline()||!impact.version||impact.from!==n.department||
    impact.node!==n.id||impact.department!==department)throw Error('设备归属已变化，请刷新后重新核对。');
  const list=ids=>ids.length?ids.slice(0,6).join('、')+(ids.length>6?' 等 '+ids.length+' 项':''):'无';
  const names=memberNames();
  const message=[
    `将 ${agentWithId(n.name,n.id)} 从「${names.department(n.department)||'未分组'}」转至「${names.department(department)||'未分组'}」？`,
    '将保留现有岗位和本机授权。匹配的员工可使用本部门符合条件的设备。',
    '随设备转移的岗位 · '+list(impact.roles),
    '原部门可能减少可用设备的员工 · '+list(impact.leaving),
    '新部门可能增加可用设备的员工 · '+list(impact.joining),
    `两个部门有 ${impact.queued} 条匹配的排队任务。已有任务、资料与历史费用保留原归属。`
  ];
  return confirm(message.join('\n\n'))?impact.version:null;
}
function settingsEditor(n,addId) {
  const draft=addId?{...n,allowedAgents:[...new Set([...(n.allowedAgents??n.reportedAgents),addId])]}:n;
  const expected={name:n.name,group:n.group,department:n.department,
    allowedAgents:n.allowedAgents,autoThrottle:n.localThrottle};
  edit(addId?'加入接单范围':'设备设置',`${addId?`<p>已预选 ${esc(nodeAgentText(n,addId))}。请核对并保存整份名单。</p>`:''}<p>节点 ID 为 ${esc(n.id)}。变更部门前请先排空执行中的任务。</p>
    <label>设备名称<input name="name" maxlength="64" value="${esc(n.name)}" placeholder="${esc(n.id)}"></label>
    <div class="pair"><label>分组<input name="group" maxlength="64" value="${esc(n.group)}"></label>
    <label>部门<input name="department" list="orgDepartmentChoices" maxlength="64" value="${esc(n.department)}"></label></div>${departmentChoices()}
    ${rules(draft)}
    <p id="memberScope" aria-live="polite"></p>`,'保存设置',async d=>{
      const rules=rulesInput(d),current=findNode(n.id);
      if(!isAdmin()||!operationOnline()||!current||(addId&&(!memberRoster.live(addId)||
        (!n.allowedAgents&&current.reportedAgents.some(id=>!n.reportedAgents.includes(id))))))
        throw Error('设备或成员已变化，请刷新后重新选择');
      if(rules.allowedAgents?.length>256)throw Error('指定名单最多保存 256 个 ID，请核对范围');
      const pending=pendingMembers(current,rules.allowedAgents);
      const department=checkedDepartmentInput(d.get('department'));
      const moveVersion=pool.organization&&n.department!==department?await previewMove(n,department):undefined;
      if(moveVersion===null)return false;
      await request(endpoint('nodes',n.id,'settings'),{expected,...rules,name:d.get('name').trim(),
        group:d.get('group').trim(),department,moveVersion});
      return pending.length?'设备设置已保存，'+pending.length+' 个智能体待本机放行':'设备设置已保存';
    });
  bindScope();
  if(pool.demo)return;
  const {scope,allowedAgents}=editForm.elements;
  if(n.setupPending){
    scope.closest('label').hidden=true;
    $('#agentsField').hidden=true;
    $('#memberScope').textContent='先保存名称、分组和部门。接单范围请在设备详情单独勾选。';
    return;
  }
  const explain=()=>{
    const hint=$('#memberScope'),specific=scope.value==='some';
    const pending=specific?pendingMembers(n,splitIds(allowedAgents.value)):[];
    const reminder=specific?'指定名单只允许所列成员。以后新增的智能体也需手动加入名单。':
      '不额外限制时，沿用本机授权名单。'+(n.machine?.followAgents===true?'本机已开启自动跟随 OpenClaw，新增成员仅授权派单。':'');
    hint.classList.toggle('dispatchPending',!!pending.length);
    hint.textContent=pending.length?reminder+' 待本机放行 · '+nodeAgentList(n,pending)+'。'+workerGrantHint(n):reminder;
  };
  scope.addEventListener('change',explain);
  allowedAgents.addEventListener('input',explain);
  explain();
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
      if (!confirm(`确定更改${name==='*'?'全部节点':`分组「${name}」`}的调度规则？`)) return false;
      await request('policies',body);
      return '调度策略已更新';
    });
  const select = editForm.elements.range;
  select.onchange = ()=>{
    const data = Object.hasOwn(policies,select.value)?policies[select.value]:{};
    $('#newGroup').hidden = !!select.value;
    $('#scopeRules').innerHTML = `<label>每台并发上限<input type="number" name="limit" min="1" max="64" placeholder="留空不额外限制" value="${esc(data.maxSlots)}"></label>`+rules(data,
      pool.nodes.filter(n=>select.value==='*'||n.group===select.value&&select.value));
    bindScope();
  };
  select.onchange();
}
function remoteEditor(n) {
  const expectedId=n.remoteId||'',expectedFingerprint=n.machine?.fingerprint;
  edit('绑定 RustDesk',`<p>${esc(n.id)} 仅保存公开设备 ID。请核对目标 Mac 的 RustDesk 客户端，不要填写密码。</p>
    <label>RustDesk ID<input type="text" name="remoteId" inputmode="numeric" pattern="[1-9][0-9]{5,15}" value="${esc(n.remoteId)}" placeholder="6 至 16 位数字" ${n.remoteId?'':'required'}></label>
    ${n.remoteId?'<p>清空 ID 后保存即可解除绑定。</p>':''}`,'保存绑定',async d=>{
      const remoteId = d.get('remoteId');
      if (!remoteId && !confirm('确定解除这台设备的 RustDesk 绑定？')) return false;
      await request(endpoint('nodes',n.id,'remote'),{remoteId,expectedId,expectedFingerprint});
      return remoteId?'已保存 RustDesk ID':'已解除绑定';
    });
}
// The browser passes only a previously bound ID. RustDesk handles authentication.
async function openDesktop(n,reason,quick=false){
  if(!pool||!isAdmin()||pool.demo||!n?.remoteId||!operationOnline())throw Error('请先刷新设备绑定和管理端连接');
  const view=remoteView,account=activeToken,path=location.hash,{id,remoteId}=n;
  const expectedFingerprint=n.machine?.fingerprint;
  const selected=()=>page==='remote'?$('#rcHome')?.isDesktopTarget?.(id,remoteId):page==='nodes'&&deviceId===id;
  const current=()=>remoteView===view&&account===activeToken&&account===sessionStorage.getItem(tokenKey)&&
    location.hash===path&&pool&&isAdmin()&&!pool.demo&&selected()&&findNode(id)?.remoteId===remoteId&&
    findNode(id)?.machine?.fingerprint===expectedFingerprint&&operationOnline();
  if(!current())throw Error('设备绑定已变化，请重新核对');
  const result=await request(endpoint('nodes',id,'connect'),{reason,expectedId:remoteId,expectedFingerprint});
  if(!current()||(quick&&document.querySelector('dialog[open]')))return;
  const uri='rustdesk://connection/new/'+remoteId;
  if(!/^[1-9]\d{5,15}$/.test(remoteId)||result.id!==remoteId||result.url!==uri)
    throw Error('目标 ID 与绑定记录不符，请重新核对设备');
  info('在 RustDesk 中继续',`<p>已记录 ${esc(id)} 的连接申请。${quick?'若浏览器询问，请允许打开 RustDesk。未自动打开时可点击下方链接。':'请在原生客户端完成验证。'}实际连接状态以客户端为准。</p>
    <a class="launch" href="${esc(uri)}" rel="noreferrer">打开 RustDesk 连接 ${esc(id)}</a>
    <p>也可在 RustDesk 中输入设备 ID。</p><pre class="secret">${esc(remoteId)}</pre>`);
  const link=$('#fields a.launch');
  link.addEventListener('click',event=>{
    if(!current()||link.getAttribute('href')!==uri){
      event.preventDefault();
      link.removeAttribute('href');
      $('#editError').textContent='设备或登录状态已变化，请重新发起连接';
    }
  });
  if(quick)link.click();
}
async function quickDesktop(n,button){
  if(remoteOpening)return;
  if(!n?.remoteId||button.dataset.peer!==n.remoteId)throw Error('设备绑定已变化，请重新核对');
  remoteOpening=button.disabled=true;
  try{await openDesktop(n,'例行巡检',true)}
  finally{remoteOpening=button.disabled=false}
}
function connectEditor(n) {
  edit('申请远程桌面',`<p>目标节点 ${esc(n.id)}，RustDesk ID 为 ${esc(n.remoteId)}。控制台记录申请，验证由 RustDesk 处理。</p>
    <label>连接原因<textarea name="reason" rows="3" required minlength="2" maxlength="120" placeholder="填写维护原因，不要包含密码"></textarea></label>`,'记录申请并获取链接',
    d=>openDesktop(n,d.get('reason').trim()));
}
// Keep the browser's numeric comparison in step with lib/protocol.mjs.
// Only the intersection of exact, locally authorized tags can be submitted.
const clawUpgradeTag=s=>typeof s==='string'&&/^20\d\d\.\d{1,2}\.\d{1,2}(?:-\d{1,4})?$/.test(s);
function clawUpgradeCompare(left,right){
  const a=left.split(/[.-]/).map(Number),b=right.split(/[.-]/).map(Number);
  return a[0]-b[0]||a[1]-b[1]||a[2]-b[2]||(a[3]||0)-(b[3]||0);
}
function allowedUpgrades(n){
  const m=n?.machine,list=m?.upgradeVersions;
  if(!m?.managed||!clawUpgradeTag(m.version)||!Array.isArray(list)||list.length>(m.managedStable?129:128)||
    !list.every(clawUpgradeTag))return [];
  return [...new Set(list)].filter(tag=>clawUpgradeCompare(tag,m.version)>0)
    .sort((a,b)=>clawUpgradeCompare(b,a));
}
function clawUpgradeReview(nodes){
  const items=nodes.map(n=>{
    const m=n.machine,versions=allowedUpgrades(n);
    const issue=!m?'未收到 OpenClaw 清单，请刷新设备信息。':
      !m.managed?'仅探测，请先在本机启用受控管理。':
      !Array.isArray(m.upgradeVersions)?'未上报升级授权，请更新并重载 Worker。':
      !clawUpgradeTag(m.version)?'无法确认当前版本，请刷新设备信息。':
      !versions.length&&m.delegation?.upgrades&&m.version===m.upgradeCheck?.latestVersion&&
        m.upgradeCheck.healthy&&!m.upgradeCheck.pending&&!m.upgradeCheck.split?'已是最新版本。':
      !versions.length&&m.delegation?.upgrades?'已托管官方稳定版升级，请核验版本后重试。':
      !m.upgradeVersions.length?'本机尚未配置有效的 WORKER_UPGRADES。':
      !versions.length?'本机授权清单中没有更高版本。':
      m.power?.pendingPower?'已有电源计划，请先核对关机或重启安排。':'';
    return {n,versions,issue};
  });
  const available=items.length&&items.length<=50&&!items.some(i=>i.issue);
  const common=available?items[0].versions.filter(v=>items.every(i=>i.versions.includes(v))):[];
  const signature=JSON.stringify(items.map(({n,versions,issue})=>[
    n.id,n.name,n.machine?.fingerprint,n.machine?.version,pool.enrollmentRefs?.[n.id],versions,issue
  ]));
  return {items,common,signature};
}
const clawUpgradeNotice='升级与核验可能需要数分钟，回传期限为 30 分钟。请勿重复提交。将更新 CLI。若 OpenClaw 要求重启才能激活已暂存版本，Worker 将在确认版本和本次更新任务匹配后重启 Gateway，期间网关会短暂中断。';
function clawUpgradeFields({items,common}){
  const disabled=!common.length;
  const hint=!items.length?'请先选择目标设备。':
    items.length>50?'每批最多选择 50 台设备。':
    items.some(item=>item.issue)?'部分设备无法升级，请核对下方原因或调整选择。':
    disabled?'所选设备没有共同的更高版本。可按授权版本分批升级。':
    '仅列出每台所选设备均已授权、且高于各机当前版本的 OpenClaw CLI 版本。';
  return `<label>目标版本<select name="version" id="upTarget" required aria-describedby="upHint" ${disabled?'disabled':''}>
    ${option('',disabled?'暂无可选版本':'请选择目标版本')}${selectItems(common)}</select></label>
    <p id="upHint" class="${disabled?'notice':''}" role="status">${hint}</p>
    ${items.length&&items.length<=50?`<ul class="upInventory" tabindex="0" aria-label="设备版本与升级授权">${items.map(({n,versions,issue})=>
      `<li><strong>${esc(n.name&&n.name!==n.id?n.name+'（'+n.id+'）':n.id)}</strong>
        <span>当前版本 · ${esc(n.machine?.version||'未知')}</span>
        <p${issue?' class="upIssue"':''}>${esc(issue||'可升级至 '+versions.join('、'))}</p></li>`).join('')}</ul>`:''}
    <div class="upGuide">
      <button type="button" id="upRefresh" class="simple">重读最近心跳</button>
      ${isAdmin()&&!pool.demo?(location.hash==='#management/versions'?
        button('close','','返回升级授权','simple'):'<a href="#management/versions">如何配置升级授权 '+icon('next')+'</a>'):''}
    </div>
    ${disabled?'':`<p class="notice">${clawUpgradeNotice}</p>`}
    ${disabled||!isAdmin()?`<p>可在执行机控制台托管官方稳定版升级，或在「高级设置」编辑固定版本。rc.72 起，已登记的受限管理 Worker 会在下次心跳同步清单。${!isAdmin()?'授权调整请联系设备管理员。':''}</p>`:''}`;
}

function commandBusy(n,kind){
  const active=pool.commands.filter(c=>c.node===n.id&&['pending','queued','running','review'].includes(c.status));
  if(n.openCommand&&!active.some(c=>c.id===n.openCommand.id))return true;
  return active.some(c=>kind!=='probe'||c.kind!=='upgrade'||c.status!=='review');
}

// For a batch, one visible choice must work on every selected Mac. The Worker
// independently checks its local delegation and the fresh OpenClaw inventory.
const commonItems=(nodes,read)=>{
  if(!nodes.length)return [];
  const [first,...rest]=nodes.map(n=>new Set(read(n)));
  return [...first].filter(value=>rest.every(set=>set.has(value)));
};
const grantedModels=d=>[...d.allowedModels,...(d.models?d.availableModels:[])];
const grantedMembers=n=>{
  const d=n.machine?.delegation;
  if(!d?.agents||d.allowedAgents.length>=256)return [];
  const existing=new Set(d.allowedAgents);
  return n.machine.agents.map(a=>a.id).filter(id=>!existing.has(id));
};
const managementReadiness=n=>!n.online?'设备离线':n.setupPending?'请先完成接入设置':
  !n.machine?.checkedAt||Math.abs(n.machine.checkedAt-pool.now)>=90000?'本机清单已过期，请刷新设备信息':'';
const extensionIssue=n=>managementReadiness(n)?managementReadiness(n):
  !n.machine?.managed?'需先启用受控管理':!n.machine.delegation?'尚未上报托管权限，请检查 Worker 版本':
  !n.machine.delegation.agents&&!n.machine.delegation.slots?'未托管成员或并发授权':'';
function delegatedFields(nodes,preset){
  if(!canExtend()||!nodes.length||nodes.length>50)return '';
  const agents=commonItems(nodes,grantedMembers);
  const ceiling=Math.max(...nodes.map(dispatchCeiling));
  const raise=ceiling<64&&nodes.every(n=>n.machine?.delegation?.slots&&Number.isInteger(n.slotCeiling));
  const suggestion=preset===':pending:'&&nodes.length===1;
  const suggested=suggestion?pendingMembers(nodes[0]):[preset];
  const roster=agents.map(id=>{
    const caption=nodeAgentText(nodes[0],id);
    const text=nodes.every(n=>nodeAgentText(n,id)===caption)?caption:id+'（各机名称不同）';
    return `<label class="tick"><input type="checkbox" name="members" value="${esc(id)}" ${suggested.includes(id)?'checked':''}>${esc(text)}</label>`;
  }).join('');
  return `<p>只追加勾选的本机授权。已有的授权保留，实际接单仍受设备名单、分组及集群策略限制。</p>
    ${roster?`<fieldset class="picks dgPicks"><legend>可追加的智能体 · ${agents.length}</legend>${roster}</fieldset>`:
      '<p>未找到全部设备都能追加的智能体。请核对本机清单、授权或分批处理。</p>'}
    ${raise?`<label>本机并发授权上限<select name="slots">
      ${option('','保持现有授权')}${Array.from({length:64-ceiling},(_,i)=>option(ceiling+i+1,ceiling+i+1+' 个任务')).join('')}
      </select></label><p>提高上限不改变本机默认并发。已保存的调度目标可能在下次心跳后生效。</p>`:
      '<p>所选设备无法共同提高并发授权上限。</p>'}`;
}
const delegatedKinds=new Set(['agent.add','dispatch.extend','agent.remove','model.set','skill.enable','skill.disable']);
function managedArgs(kind,data){
  if(kind==='dispatch.extend')return {agents:data.getAll('members'),slots:data.get('slots')?Number(data.get('slots')):null};
  const args={};
  for(const key of ['model','agent','version','backup','skill']){
    const value=data.get(key)?.trim();
    if(value)args[key]=value;
  }
  return args;
}
function delegationSignature(nodes){
  return JSON.stringify(nodes.map(n=>[n.id,n.name,pool.enrollmentRefs?.[n.id],n.machine?.fingerprint,n.workerVersion,
    n.machine?.managed,n.machine?.delegation,dispatchCeiling(n),n.machine?.agents.map(a=>[a.id,a.name]),n.cap,n.allowedAgents]));
}
function delegationCheck(n,kind,args){
  const m=n.machine,d=m?.delegation;
  const {agent,model,skill,agents,slots}=args;
  if(kind==='dispatch.extend'){
    const issue=extensionIssue(n);
    if(issue)return issue;
    if(!agents.length&&slots===null)return '请勾选智能体或选择更高的并发授权上限';
    if(slots!==null&&(!d.slots||!Number.isInteger(slots)||slots<=dispatchCeiling(n)||slots>64))return '请核对并发授权上限';
    if(agents.length+d.allowedAgents.length>256)return '本机明确授权的成员合计不能超过 256 个';
    const candidates=new Set(grantedMembers(n));
    if(agents.some(id=>!candidates.has(id)))return '可追加的成员已变化，请重新选择';
    return '';
  }
  if(kind==='agent.add'){
    if(d&&managementReadiness(n))return managementReadiness(n);
    if(!agent)return '请填写新智能体 ID';
    if(!/^[a-z][a-z0-9_-]{0,63}$/.test(agent)||['main','default','constructor','prototype'].includes(agent))return '请输入非保留 ID，以小写字母开头，仅含小写字母、数字、短横线或下划线';
    if(m?.agents.some(a=>a.id.toLowerCase()===agent))return '此 ID 已存在，请换用新 ID 或为已有成员扩展授权';
    if(m?.inventoryOverflow||m?.agents.length>=(n.mock?256:512))return '本机智能体已达上限';
    if(d&&!d.allowedAgents.includes(agent)){
      if(!d.create)return '尚未托管创建，且该 ID 未获本机固定授权';
      if(d.allowedAgents.length>=256)return '本机明确授权的成员已达 256 个';
    }
  }
  if(!d)return '';
  if(model&&!grantedModels(d).includes(model))return '该模型超出本机授权范围';
  if(agent&&kind!=='agent.add'&&!d.allowedAgents.includes(agent))return '该成员仅在发现清单内，请先扩展接单授权';
  if(kind==='agent.remove'&&agent&&!d.removable.includes(agent))return '该成员未获本机解绑授权';
  if(skill&&!d.skills&&!d.allowedSkills.includes(skill))return '该技能未获本机授权';
  return '';
}
function delegationFeedback(nodes,kind,args){
  const items=nodes.map(n=>{
    const d=n.machine?.delegation;
    const issue=kind==='agent.add'&&!args.agent?'':delegationCheck(n,kind,args);
    let label='';
    if(kind==='dispatch.extend')label='可追加 '+grantedMembers(n).length+' 个成员 · 上限 '+dispatchCeiling(n)+(d?.slots?'（可提高）':'');
    if(kind==='agent.add')label=d?.allowedAgents.includes(args.agent)?'使用本机固定授权':
      d?.create?'已托管创建 · 核验后自动追加成员授权':d?'仅允许已授权的 ID':'旧版授权由本机执行时核验';
    return {n,issue,label};
  });
  const blocked=items.some(x=>x.issue);
  const show=blocked||kind==='agent.add'||kind==='dispatch.extend';
  const rows=show?items.map(({n,issue,label})=>`<li><strong>${esc(n.name?n.name+' · '+n.id:n.id)}</strong>
      <span>${esc(label)}</span>${issue?`<p class="upIssue">${esc(issue)}</p>`:''}</li>`).join(''):'';
  const host=$('#dgReview');
  host.innerHTML=`${rows?`<ul class="upInventory" aria-label="目标授权核对">${rows}</ul>`:''}
    ${show&&!pool.demo?`<p>${managementHow}</p>`:''}`;
  return blocked||kind==='agent.add'&&!args.agent;
}

function commandFields(kind,nodes,preset) {
  const upgrade=kind==='upgrade'?clawUpgradeReview(nodes):null;
  const same = key => {
    const values = n=> (n.machine?.[key] || []).map(x=>key==='agents'?x.id:key==='skills'?x.name:x);
    return nodes.length ? values(nodes[0]).filter(s=>nodes.every(n=>values(n).includes(s))) : [];
  };
  const agentOptions=id=>{
    const label=nodeAgentText(nodes[0],id);
    return option(id,nodes.every(n=>nodeAgentText(n,id)===label)?label:id+'（各机名称不同）');
  };
  const pick = (name,title,values,emptyLabel) => `<label>${title}<select name="${name}" ${emptyLabel?'':'required'}>
    ${emptyLabel?option('',emptyLabel):option('','请选择')}${name==='agent'?values.map(agentOptions).join(''):selectItems(values)}</select></label>`;
  const model=required=>{
    const known=nodes.filter(n=>n.machine?.delegation);
    const common=commonItems(known,n=>grantedModels(n.machine.delegation));
    return `<label>模型 ID${required?'':'（可选）'}<input name="model" placeholder="供应商/模型名称"
      maxlength="192" ${required?'required':''} ${common.length?'list="dgModels"':''} autocomplete="off"></label>
      ${common.length?`<datalist id="dgModels">${selectItems(common)}</datalist>`:''}
      ${known.length?`<p>${common.length?'已按上报的授权范围筛选模型建议。':'未发现共同授权的模型。'}${required?'':'留空使用各机默认模型。'}</p>`:''}`;
  };
  const fields = {
    'agent.add':()=>`<label>新智能体 ID<input name="agent" required maxlength="64" placeholder="如 research" autocapitalize="none" autocomplete="off" spellcheck="false"></label>
      <p>已托管创建的设备会在创建并核验后自动追加本机成员授权。若设备采用指定名单，还需在「设备设置」选择新成员。多台设备可使用同一个 ID。</p>${model(false)}`,
    'dispatch.extend':()=>delegatedFields(nodes,preset),
    'model.set':()=>pick('agent','设置范围',same('agents'),'默认模型')+model(true),
    'agent.remove':()=>pick('agent','要解绑的智能体',same('agents').filter(a=>!['main','default'].includes(a)))+'<p>解绑会移除配置，保留本机文件。</p>',
    'skill.enable':()=>pick('skill','启用技能',same('skills').filter(name=>!name.includes('.'))),
    'skill.disable':()=>pick('skill','停用技能',same('skills').filter(name=>!name.includes('.'))),
    'backup':()=>'<p>仅备份 OpenClaw 主配置，备份保存在目标设备。</p>',
    'restore':()=>pick('backup','本机备份',same('backups'))+'<p>将覆盖当前 OpenClaw 主配置。真实设备请先停止网关，确认保留了可用备份。</p>',
    'upgrade':()=>clawUpgradeFields(upgrade),
    'probe':()=>'<p>读取设备、智能体和版本信息。新版 Worker 会核对 CLI、运行中的 Gateway 和更新结果。此操作不会安装软件或重启网关。</p>',
    'gateway.stop':()=>'<p>停止网关会影响此设备的 OpenClaw 服务。</p>'
  };
  const blocked = nodes.filter(n=>!n.machine || kind!=='probe' && !n.machine.managed);
  const review=delegatedKinds.has(kind)&&nodes.length&&nodes.length<=50;
  const approval = !isAdmin() && kind!=='probe';
  const conflict = nodes.filter(n=>commandBusy(n,kind));
  const onlineRequired=kind==='dispatch.extend'||kind==='agent.add'&&nodes.some(n=>n.machine?.delegation);
  const alert = !nodes.length || nodes.length>50 ? '请选择 1 至 50 台设备' :
    blocked.length && !upgrade ? '尚未上报或未开启受控管理：'+blocked.map(n=>n.id).join('、') :
    conflict.length ? '已有待处理运维操作：'+conflict.map(n=>n.id).join('、') : '';
  $('#arguments').innerHTML = (fields[kind]?.() || '') + (review?'<div id="dgReview" aria-live="polite"></div>':'') + (alert ? `<p class="notice">${esc(alert)}</p>` :
    `<p>${approval?'需要管理员批准。':''}设备完成在途任务后执行。${!onlineRequired&&nodes.some(n=>!n.online)?'离线设备需在请求过期前重新上线。':''}</p>`);
  $('#save').textContent = approval?'申请审批':'提交操作';
  $('#save').disabled = !!alert || !!(upgrade&&!upgrade.common.length);
  if(kind==='dispatch.extend'){
    const field=editForm.elements.slots;
    if(field&&preset===':pending:'&&nodes.length===1&&nodes[0].cap>dispatchCeiling(nodes[0]))field.value=String(nodes[0].cap);
  }else if (preset && !upgrade) {
    const target = $('#arguments select');
    if (target && [...target.options].some(o=>o.value===preset)) target.value=preset;
  }
  const host=$('#arguments');
  host.oninput=host.onchange=null;
  if(review){
    const inspect=()=>{
      if(submitting)return;
      const blocked=delegationFeedback(nodes,kind,managedArgs(kind,new FormData(editForm)));
      $('#save').disabled=!!alert||blocked;
    };
    host.oninput=host.onchange=inspect;
    inspect();
  }
  return upgrade;
}
function commandEditor(initialIds,initialKind='probe',preset='') {
  if (operationUnconfirmed()) return;
  if (!pool.nodes.length) return info('发起运维','<p>请先接入至少一台设备。</p>');
  const targetSelector = initialIds.length ? `<p>目标设备（${initialIds.length} 台）</p><div class="targetList">${esc(initialIds.join('、'))}</div>` :
    `<fieldset class="picks"><legend>目标设备（最多 50 台）</legend>${pool.nodes.map(n=>
      `<label class="tick"><input type="checkbox" name="nodes" value="${esc(n.id)}">${esc(n.id)} · ${esc(nodeStates[nodeStatus(n)])}</label>`).join('')}</fieldset>`;
  const ids = ()=>initialIds.length ? [...initialIds] : new FormData(editForm).getAll('nodes');
  let upgrade,signature;
  const choices=canExtend()?{...commandNames,'dispatch.extend':'扩展接单授权'}:commandNames;
  edit('发起运维',`${targetSelector}
    <label>操作<select name="kind">${options(choices)}</select></label>
    <div id="arguments"></div>`,'提交操作',async d=>{
      const nodes = ids(), kind = d.get('kind');
      if(!Object.hasOwn(choices,kind)||!nodes.length||nodes.length>50||kind==='dispatch.extend'&&!canExtend())
        throw Error('请核对操作权限和所选设备。');
      const args=managedArgs(kind,d);
      if(delegatedKinds.has(kind)){
        const current=nodes.map(findNode).filter(Boolean);
        if(current.length!==nodes.length||signature!==delegationSignature(current)||
           current.some(n=>!n.machine?.managed||commandBusy(n,kind)))
          throw Error('设备、授权或清单已变化，请关闭并重新核对。');
        for(const n of current){
          const issue=delegationCheck(n,kind,args);
          if(issue)throw Error(n.id+' · '+issue);
        }
      }
      if(kind==='upgrade'){
        const current=nodes.map(findNode).filter(Boolean);
        const review=clawUpgradeReview(current);
        if(current.length!==nodes.length||review.signature!==upgrade?.signature||!review.common.includes(args.version))
          throw Error('设备、版本或授权已变化，请重读最近心跳后重新选择目标版本。');
      }
      const title=choices[kind]+(kind==='upgrade'?' 至 '+args.version:kind==='agent.add'?' '+args.agent:
        kind==='dispatch.extend'?' · '+[args.agents.length&&'追加 '+args.agents.length+' 个成员',args.slots&&'本机上限 '+args.slots].filter(Boolean).join(' · '):'');
      if ((nodes.length>1 || ['restore','gateway.stop','gateway.restart','agent.remove','upgrade','dispatch.extend'].includes(kind)) &&
          !confirm(`确认向 ${nodes.length} 台设备提交「${title}」？\n${nodes.join('、')}${kind==='upgrade'?'\n'+clawUpgradeNotice:''}`)) return false;
      const result = await submitOperation({nodes,kind,args});
      if (!result) return;
      batch.clear();
      if (deviceId) location.hash = `nodes/${deviceId}/commands`;
      else if (page!=='commands') location.hash = 'commands';
      return result.status==='pending'?'已提交，等待管理员审批':'已加入运维队列';
    });
  const select = editForm.elements.kind;
  select.value = initialKind;
  const setup = preset=>{
    const selected=ids(),current=selected.map(findNode).filter(Boolean);
    $('#editError').textContent='';
    signature=delegatedKinds.has(select.value)?delegationSignature(current):null;
    upgrade=commandFields(select.value,current,preset);
    if(!upgrade)return;
    if(preset&&upgrade.common.includes(preset))$('#upTarget').value=preset;
    $('#upRefresh').onclick=()=>{if(!submitting)setup('')};
    if(current.length!==selected.length){
      $('#save').disabled=true;
      $('#upTarget').disabled=true;
      $('#editError').textContent='部分设备已不在清单中，请重新选择设备。';
    }
  };
  select.onchange = ()=>setup('');
  for (const checkbox of editForm.querySelectorAll('[name=nodes]')) checkbox.onchange = ()=>setup('');
  setup(preset);
}


function stepLabels() {
  const rows = [...$('#steps').children];
  for (const [i,row] of rows.entries()) {
    row.querySelector('strong').textContent = '步骤 '+(i+1);
    row.querySelector('[data-action=removeStep]').hidden = rows.length<=2;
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
    <label class="tick"><input type="checkbox" name="desktop">独占桌面</label></div>
    <details class="wfRules">
      <summary>并行、等待与条件 <small></small></summary>
      <label class="tick"><input name="parallel" type="checkbox"> 与上一步并行</label>
      <p>同组任务可同时接单，后一组等待整组成功。首步和最终汇总不能勾选并行。</p>
      <label class="tick"><input name="approval" type="checkbox"> 开始本组前由管理员审批</label>
      <label>开始前等待（秒）<input type="number" min="0" max="604800" step="1" name="delaySeconds" placeholder="0"></label>
      <p>等待和审批在本组第一步设置。等待从上一组完成后开始，最长 7 天。</p>
      <label>前序结果包含以下文字时使用本步指令<input name="ifContains" maxlength="80" placeholder="留空则不判断"></label>
      <label>未匹配时改用的指令<textarea name="elsePrompt" rows="2" maxlength="2000"></textarea></label>
      <p>条件只匹配一份已选前序结果，区分大小写。两种情况使用同一接单范围。</p>
    </details>
    ${button('stepPreflight','',icon('flow')+'预检本步派单')}`);
  section.querySelector('[name=route]').onchange=e=>{
    const byRole=e.target.value==='role';
    section.querySelector('[data-agent]').textContent=byRole?'路由角色':'智能体 ID';
    const field=section.querySelector('[name=agent]');
    field.value='';
    field.setAttribute('list',byRole?'flowRoles':'flowAgents');
  };
  $('#steps').append(section);
  stepLabels();
}

function formatSize(bytes){
  if(!Number.isFinite(bytes)||bytes<0)return '未读取';
  const units=['B','KiB','MiB','GiB','TiB','PiB'];
  let i=0;
  while(bytes>=1024&&i<units.length-1){bytes/=1024;i++;}
  // Do not round remaining disk space up across a unit boundary.
  return Math.floor(bytes*1000)/1000+' '+units[i];
}
const formatDisk=gib=>Number.isFinite(gib)?formatSize(gib*1024**3):'未上报';
function uploadEditor() {
  const library=librarySession;
  if(!library?.current())return toast('请在连接恢复后再上传。');
  edit('上传资料',`<label>资料类型<select name="kind">${option('file','共享文件')}${option('knowledge','知识资料')}</select></label>
    <label>所属部门<input name="department" list="orgDepartmentChoices" maxlength="64" value="${esc(pool.user?.department)}" ${role()==='employee'?'readonly':''}></label>${departmentChoices()}
    <label>选择文件<input type="file" name="document" required></label>
    <p>共享文件最大 5 MiB。知识资料限 512 KiB 以内的 UTF-8 编码 txt、md、csv 或 json 文件。每位用户可保存 ${formatSize((pool.storageLimits?.documentsMiB??512)*1048576)} 资料。</p>`,'上传',async d=>{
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
      if(!editor.open||!library.current())return false;
      await request('files',{name:file.name,department:checkedDepartmentInput(d.get('department')),kind,data,type:file.type});
      if(!library.current())return false;
      library.clear();
      return '资料已上传';
    });
  editForm.elements.kind.onchange = ()=>{
    editForm.elements.document.accept = editForm.elements.kind.value==='knowledge'?'.txt,.md,.csv,.json':'';
  };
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
    nodeList.sync();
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
    case 'ipRegions': return isAdmin()&&node&&editRegions();
    case 'deviceAddress':
      if(!isAdmin()||!node||!operationOnline())return;
      await request('nodes/'+encodeURIComponent(id)+'/locate',{addressAt:Number(control.dataset.at)});
      toast('已请求设备查询参考地址');
      return refresh();
    case 'deviceLocate':
      if(!isAdmin()||!node||!operationOnline())return;
      await request('nodes/'+encodeURIComponent(id)+'/locate',{});
      toast('已请求设备更新系统位置');
      return refresh();
    case 'deviceTransfer': return node&&!node.mock&&id===deviceId&&isAdmin()&&renderDrive(id);
    case 'deviceSite': return isAdmin()&&node&&editDeviceSite(node);
    case 'workerConsole': return node&&workerConsoleGuide(node);
    case 'inactiveUsers': return openInactiveUsers();
    case 'targetGuides': return isAdmin() && openTargetGuides();
    case 'approvalNotices': return approvalNotices.open();
    case 'expiryNotices': return expiryNotices.open();
    case 'outageNotices': return outageNotices.open();
    case 'pendingEnrollments': return openEnrollmentInbox(id);
    case 'outageHistory': return openOutageHistory(id);
    case 'readiness': if(canOperate())return openReadiness(id?[id]:[...batch]);return;
    case 'maintenance': return openMaintenance(id?[id]:[...batch]);
    case 'lateList': return openLateList();
    case 'deliveryQueue': return deliveryQueue();
    case 'impactList': return openImpact();
    case 'budgets': return openBudgets();
    case 'stepPreflight': case 'jobPreflight': case 'capPreflight': case 'appPreflight': case 'memberPreflight':
      return openPreflight(control);
    case 'impact': return openImpact(id);
    case 'waiting': return openWaiting();
    case 'diagnose': return openDiagnostic(id);
    case 'snapshotInfo': return canOperate() && backupGuide();
    case 'jobHistory': return openHistory(id);
    case 'endpoints': return showEndpoints();
    case 'resolveJob': case 'firstConnect': case 'firstJob': case 'openGuide': case 'copyText': case 'clearTicket':
    case 'approvalDemo': case 'appCreate': case 'appRotate': case 'appRevoke': case 'appReview': case 'appReject':
    case 'appEdit': case 'appSettings': case 'appIntake': case 'appGrantHistory': case 'approvals': case 'appDecision':
    case 'appConnect': case 'appLedger': case 'appReceipts': case 'appJobs': case 'appClone': case 'capAdd': case 'capRemove':
      return portalAction(control);
    case 'coverageBatch': return startCoverageBatch();
    case 'clearBatch': batch.clear(); return nodeList.sync();
    case 'batchPause': return processBatch('pause');
    case 'batchResume': return processBatch('resume');
    case 'workerUpdates': return openWorkerUpdates(id?[id]:[...batch]);
    case 'batchCommand': return commandEditor([...batch]);
    case 'enrollmentAlign': case 'enrollmentReset':
      return showEnrollment()&&node&&expectationEditor(node,verb==='enrollmentReset');
    case 'enrollmentRetry':
      if(deviceId===id&&deviceTab==='enrollment'&&showEnrollment()){enrollmentView=null;render()}
      return;
    case 'setupRefresh': return showEnrollment()&&refresh(false);
    case 'commission': return showEnrollment()&&node&&commissionEditor(node);
    case 'nodeBatch': return showEnrollment()&&node&&openEnrollmentHistory(id);
    case 'policy': return policyEditor();
    case 'settings': return isAdmin()&&node&&settingsEditor(node);
    case 'joinDispatch':
      if(!showEnrollment()||!memberRoster.live(id))return toast('设备或智能体状态已变化，请刷新后重新选择');
      if(findNode(deviceId)?.setupPending)return commissionEditor(findNode(deviceId));
      return settingsEditor(findNode(deviceId),id);
    case 'capacity': return canOperate()&&node&&capacityEditor(node);
    case 'remote': return remoteEditor(node);
    case 'connect': return connectEditor(node);
    case 'remoteQuick': return quickDesktop(node,control);
    case 'command': return commandEditor([id],kind,preset);
    case 'editSkills': {
      const current = findNode(deviceId);
      return skillScopeEditor(current,machineAgent(current,id));
    }
    case 'agentTask': return memberRoster.dispatch(id);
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
      }
      return;
    case 'editProfile': return isAdmin() && !pool.demo && memberProfile(id);
    case 'transferUser': return isAdmin() && !pool.demo && userEditor(id,undefined,true);
    case 'memberScope': return isAdmin() && !pool.demo && userEditor(id);
    case 'rotateUser': return openAccount(id,'rotate');
    case 'revokeUser': return openAccount(id,'revoke');
    case 'deleteFile': case 'download': case 'cite': return librarySession?.act(verb,id);
    case 'inspect': case 'approve': case 'reject': case 'cancelCommand': case 'resolve':
      return operationsSession?.act(control);
  }
}
