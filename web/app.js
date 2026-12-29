'use strict';

const $ = selector => document.querySelector(selector);
const tokenKey = 'clawpoolToken';
let activeToken=null;
const titles = {
  marketplace:'应用市场', analytics:'使用分析', messages:'消息中心', workbench:'我的工作', overview:'集群概览', nodes:'节点管理', certificates:'证书管理', openclaw:'OpenClaw 管理', management:'管理中心', connections:'接入诊断', coverage:'授权覆盖', chat:'统一对话', agents:'智能体目录', commands:'运维审批', operationBatches:'运维批次', jobs:'任务队列', sent:'我的派单', following:'我的关注', results:'结果中心', executions:'执行记录', load:'负载分析', progress:'任务进度', queue:'排队诊断', workflows:'工作流',
  skillMarket:'技能市场', apiCenter:'API 管理', remote:'远程管理', automation:'自动化中心', studio:'工作流画布', staff:'员工档案', teams:'团队协作', models:'模型中心', knowledge:'企业知识库', drive:'文件管理', files:'资料库', usage:'用量统计', events:'操作日志', users:'用户权限', apps:'应用接入', appOrders:'应用工单'
};
const states = { pending:'待审批', queued: '排队中', running: '执行中', review: '待核查', succeeded: '已完成', failed: '失败', cancelled: '已取消' };
const nodeStates = { online:'在线', paused:'已暂停', maintenance:'维护中', unhealthy:'未就绪', offline:'离线' };
let pool, page, selected, toastTimer, version = 0, syncing = 0, submitting = false;
const form = $('#jobForm');
form.elements.prompt.maxLength = 16000;
for (const input of [form.elements.tag, form.elements.agent]) {
  input.pattern = '[a-zA-Z0-9][a-zA-Z0-9_\\-]{0,63}';
  input.title = '以字母或数字开头，共 1 到 64 个字母、数字、下划线或短横线';
}

const esc = value => String(value ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const icon = id => `<svg class="icon" aria-hidden="true"><use href="#${id}"/></svg>`;
const clock = ms => new Date(ms).toLocaleTimeString('zh-CN', {hour12: false});
const date = ms => new Date(ms).toLocaleString('zh-CN', {hour12: false});
function submissionTime(ms){
  const created=new Date(ms),now=new Date(pool.now);
  const day=created.toDateString()===now.toDateString()?'':created.toLocaleDateString('zh-CN',{
    year:created.getFullYear()===now.getFullYear()?undefined:'numeric',month:'2-digit',day:'2-digit'
  });
  return (day?'<small class="jobDay">'+esc(day)+'</small>':'')+esc(clock(ms));
}
const option = (value, name) => `<option value="${esc(value)}">${esc(name)}</option>`;
const empty = message => `<div class="panel empty">${message}</div>`;
const action = (verb, id, label) =>
  `<button type="button" class="simple" data-action="${verb}" data-id="${esc(id)}">${label}</button>`;
const pill = status =>
  `<span class="pill ${esc(status)}"><span class="dot"></span>${esc(states[status] || nodeStates[status] || commandStates[status] || status)}</span>`;
const nodeStatus = nodeFilter.status;
const list = (nodes, key) => [...new Set(nodes.flatMap(n => n[key]))].sort();
const match = (...parts) => parts.join(' ').toLowerCase().includes($('#search').value.trim().toLowerCase());
const statusMatch = value => !$('#status').value || $('#status').value === value;

function toast(text) {
  clearTimeout(toastTimer);
  $('#toast').textContent = text;
  $('#toast').hidden = false;
  toastTimer = setTimeout(() => { $('#toast').hidden = true; }, 4200);
}

function signOut(message = '') {
  if($('#oncallAlert'))$('#oncallAlert').hidden=true;
  clearJobHandoff();
  resetTargetPicker();
  resetTargetGuides();
  resetApiGuide();
  approvalNotices.close(); expiryNotices.close(); outageNotices.close();
  resetOutageHistory();
  appSearches.clear();
  personalDrafts.reset();
  resetFollowAccount();
  resetQuick();
  navigationPress=null;
  version++;
  activeToken=null;
  sessionStorage.removeItem(tokenKey);
  $('#reconnect').hidden=true;
  $('#login').hidden=false;
  document.title='ClawPool · 登录控制台';
  $('#login').reset();
  resetOnboarding();
  $('#mode').removeAttribute('title');
  $('#moreLinks').replaceChildren();
  $('#pendingCount').textContent='';
  $('#pendingCount').hidden=true;
  $('#toast').textContent='';
  $('#navJobsLabel').textContent='任务队列';
  $('#appCount').textContent='';
  $('#appCount').hidden=true;
  resetEmployeeComposer();
  resetFirstAgent();
  memberRoster.clear();
  $('#availability').replaceChildren();
  $('#formError').textContent='';
  receipts.reset();
  resetSchedules();
  resetLedger();
  resetBudgets();
  resetPreflight();
  resetMaintenance();
  $('#jobPreflight').hidden=true;
  resetPricing();
  resetEnrollmentInbox();
  resetEnrollmentHistory();
  $('#openBudgets').hidden=$('#openLedger').hidden=$('#pricingOpen').hidden=true;
  pool = selected = null;
  updateScheduleEntry();
  clearWorkspace();
  for (const dialog of document.querySelectorAll('dialog')) dialog.close();
  form.reset();
  form.elements.pin.replaceChildren();
  $('#agentList').replaceChildren();
  $('#tagList').replaceChildren();
  $('#skillList').replaceChildren();
  $('#content').replaceChildren();
  $('#detailBody').replaceChildren();
  $('#search').value = '';
  $('#shell').hidden = true;
  $('#auth').hidden = false;
  $('#authError').textContent = message;
  $('#login').elements.token.focus();
}

async function request(path, body, requestId) {
  const token = sessionStorage.getItem(tokenKey);
  if(pool && activeToken!==token){
    signOut('登录状态已改变，请重新登录。');
    throw Error('登录状态已改变');
  }
  const headers = token ? { Authorization: 'Bearer ' + token } : {};
  if(path==='state')headers['X-ClawPool-Messages']='badge';
  if(path==='state')headers['X-ClawPool-Files']='recent-knowledge';
  if(pool&&isAdmin()&&/^(?:jobs\/[\w-]+|apps\/[\w-]+\/receipts)$/.test(path)&&
    (path.startsWith('apps/')||!body&&validRef(path.slice(5))))headers['X-ClawPool-App-Status']='effective';
  if (body) headers['Content-Type'] = 'application/json';
  if (path === 'workflows' && body) headers['Idempotency-Key'] = body.requestId;
  if (requestId) headers['Idempotency-Key'] = requestId;
  const response = await fetch('/api/' + path, {
    headers, method: body ? 'POST' : 'GET', body: JSON.stringify(body),
    cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout((path==='drive/chunk'||path==='drive/device')&&body?.op?.startsWith('chunk')?750000:['oncall/chat','oncall/model'].includes(path)?135000:(path.startsWith('models/')||path.startsWith('files')||path.startsWith('library/')||path.startsWith('drive/')) ? 60000 : 12000)
  });
  if (response.status === 401 && token === sessionStorage.getItem(tokenKey)) {
    const reason = token ? '访问令牌无效或已过期，请核对后重新登录。' : '';
    signOut(reason);
    throw new Error(reason);
  }
  const result = await response.json();
  if (token !== sessionStorage.getItem(tokenKey)) throw Error('登录状态已改变');
  if (!response.ok) throw Object.assign(new Error(result.error || '请求失败，请重试'),{status:response.status});
  return result;
}

// A poll can replace a navigation button between pointerdown and click.
// Continue to refresh data and permissions. If a read-only link is being
// pressed, let the next poll paint the list instead of removing its target.
let navigationPress=null;
$('#content').addEventListener('pointerdown',event=>{
  if(!event.isPrimary)return;
  const control=event.target.closest('#opPage button:not([data-action]):not(#opClear),#opPage button[data-action=inspect],#orgPage button,#obPage button,#aoPage button,[data-app-check],[data-manage],.appProfile button,#followingPage button,#nfList button,#cmControl button,#nfList [data-select-node],a[href^="#"],button:is([data-action=inactiveUsers],[data-action=targetGuides],[data-action=approvalNotices],[data-action=expiryNotices],[data-action=outageNotices],[data-action=outageHistory],[data-action=pendingEnrollments],[data-action=appLedger],[data-action=appConnect],[data-action=coverageBatch],[data-action=appJobs],[data-action=appReceipts],[data-action=job],[data-action=attempts],[data-action=node])');
  navigationPress=event.button===0&&control?{control,id:event.pointerId,until:performance.now()+5000}:null;
},true);
window.addEventListener('pointerup',event=>{
  // Touch browsers may dispatch a synthetic click just after pointerup.
  if(navigationPress?.id===event.pointerId)navigationPress.until=performance.now()+400;
},true);
window.addEventListener('pointercancel',event=>{
  if(navigationPress?.id===event.pointerId)navigationPress=null;
},true);
window.addEventListener('click',()=>{navigationPress=null;},true);
window.addEventListener('blur',()=>{navigationPress=null;});
function pressingNavigation(scope){
  return navigationPress?.control.isConnected&&navigationPress.until>performance.now()&&
    (!scope||scope.contains(navigationPress.control));
}

async function refresh(includeHistory = true) {
  const ticket = ++version;
  // A background poll can start between pointerdown and the click on Reload.
  // Let the explicit read supersede the poll and own the busy state.
  syncing = ticket;
  const keepFocus=includeHistory && document.activeElement===$('#reload');
  $('#retrySession').disabled = true;
  $('#reload').disabled = includeHistory;
  try {
    const data = await request('state');
    if (ticket !== version) return;
    const initial = !pool;
    if(!initial && (pool.user?.id!==data.user?.id || pool.user?.role!==data.user?.role ||
      pool.user?.department!==data.user?.department)){
      signOut('登录身份或权限已改变，请重新登录。');
      return;
    }
    const previous=pool;
    activeToken=sessionStorage.getItem(tokenKey);
    $('#reconnect').hidden=true;
    pool = {apps:[],appApprovals:[],enrollments:[],nodes:[],jobs:[],events:[],commands:[],files:[],users:[],alerts:[],workflows:[], ...data};
    // A restored ID is not a live device until the new Worker reports.
    // Keep it in registeredNodes for diagnosis, never offer stale controls.
    pool.nodes=pool.nodes.filter(n=>n.lastSeen!==0);
    if(!initial)quickSession?.syncTargets(previous);
    configureSession();
    $('#auth').hidden = true;
    $('#shell').hidden = false;
    $('#warning').hidden = true;
    const oncallAlert=$('#oncallAlert');
    if(oncallAlert){
      oncallAlert.hidden=!pool.oncallAlert;
      oncallAlert.textContent=pool.oncallAlert?'值班助手 · '+pool.oncallAlert+' →':'';
    }
    approvalSession?.sync();
    $('#mode').classList.toggle('sim',pool.demo);
    $('#mode').textContent = pool.demo ? '模拟环境' : roleName();
    $('#logout').hidden = pool.demo;
    $('#syncText').textContent = '已同步 · ' + clock(pool.now);
    $('.sync').classList.remove('stale');
    if (initial) { route(); receipts.resume(); }
    else if(includeHistory||!pressingNavigation()){
      const reading=render(includeHistory);
      if(includeHistory&&(['teams','openclaw'].includes(page)||location.hash==='#management/backups')){
        await reading;
        if(ticket!==version)return;
      }
    }
    maintenanceSession?.state(ticket,true);
    inboxSession?.sync(data);
    if ($('#enroll').open) syncTickets();
    if ($('#composer').open) availability();
    syncEndpoints();
    syncApiGuide();
    if ($('#detail').open) showDetail(includeHistory);
    syncFollowControls();
    if(!initial&&followingSession)await followingSession.refresh(includeHistory);
    if (includeHistory && jobHistory && page==='jobs') await openHistory('reload');
    if (!initial && includeHistory && page==='agents') await directorySession?.refresh();
    if (!initial && includeHistory && page==='workflows') await flowSession?.refresh();
    if (!initial && includeHistory) await operationsSession?.refresh();
    if (!initial && appOrdersSession) await appOrdersSession.refresh(includeHistory);
    if (!initial && operationBatchesSession) await operationBatchesSession.refresh(includeHistory);
    if (!initial && queueSession) await queueSession.refresh(includeHistory);
    if (!initial && progressSession) await progressSession.refresh(includeHistory);
    if (!initial && coverageSession) await coverageSession.refresh(includeHistory);
    if (!initial && sentSession) await sentSession.refresh(includeHistory);
    if (!initial && resultsSession) await resultsSession.refresh(includeHistory);
    if (!initial && librarySession) await librarySession.refresh(includeHistory);
    if (!initial && loadSession) await loadSession.refresh(includeHistory);
    if (!initial && executionsSession) await executionsSession.refresh(includeHistory);
    return ticket===version;
  } catch (error) {
    if (ticket !== version) return;
    if (pool) {
      markStale();
      maintenanceSession?.state(ticket,false);
    }
    else if(sessionStorage.getItem(tokenKey)){
      $('#auth').hidden=$('#reconnect').hidden=false;
      $('#login').hidden=true;
      $('#shell').hidden=true;
    }else signOut('连接失败，请检查网络或调度器状态。');
  } finally {
    if(syncing===ticket){
      syncing = 0;
      $('#retrySession').disabled = $('#reload').disabled = false;
      if(keepFocus && document.activeElement===document.body && pool) $('#reload').focus({preventScroll:true});
    }
  }
}

function markStale(){
  if(!pool) return;
  resetEnrollmentInbox();
  resetEnrollmentHistory();
  resetTargetPicker();
  resetTargetGuides();
  approvalNotices.close(); expiryNotices.close(); outageNotices.close();
  resetOutageHistory();
  resetReadiness();
  personalDrafts.suspend();
  resetJobResolution();
  resetReuse();
  suspendLibrary();
  resetQuick();
  closeQuickDetail();
  ledgerSession?.offline?.();
  appReceiptSession?.offline();
  directorySession?.offline();
  flowSession?.offline();
  operationsSession?.offline();
  operationBatchesSession?.offline();
  closeAppOrderDetail();
  appOrdersSession?.offline();
  queueSession?.offline();
  progressSession?.offline();
  sentSession?.offline();
  followingSession?.suspend(true);
  resultsSession?.offline();
  loadSession?.offline();
  executionsSession?.offline();
  connectionSession?.offline();
  coverageSession?.offline();
  stalePersonalDetail();
  const text='同步失败，当前显示上次获取的数据。正在重连…';
  if($('#warning').textContent!==text) $('#warning').textContent=text;
  $('#warning').hidden=false;
  approvalSession?.sync();
  syncEndpoints();
  syncApiGuide();
  syncFollowControls();
  receipts.sync();
  memberRoster.stale();
  syncFirstAgent();
  if(page==='nodes'&&deviceId&&['summary','location','enrollment'].includes(deviceTab))render();
  else if(page==='certificates')renderCertificateMonitor();
  else if(page==='openclaw')renderOpenClaw();
  else if(page==='teams')renderTeams();
  else if(page==='management')renderManagement();
  else nodeList.sync();
  $('#syncText').textContent='上次同步 · '+clock(pool.now);
  $('.sync').classList.add('stale');
  if ($('#enroll').open) syncTickets();
  if ($('#composer').open) employeeComposer?.sync();
  scheduleSession?.syncEmployee?.();
}

function route() {
  if (!pool || $('#studio')?.navigating?.()) return false;
  resetTargetPicker();
  resetTargetGuides();
  resetApiGuide();
  approvalNotices.close(); expiryNotices.close(); outageNotices.close();
  resetOutageHistory();
  resetQuick();
  closeQuickDetail();
  $('#detail').close();
  resetSchedules();
  resetLedger();
  resetBudgets();
  resetPreflight();
  resetMaintenance();
  resetPricing();
  resetEnrollmentInbox();
  resetEnrollmentHistory();
  resetOnboarding();
  setupRoute();
  $('#openLedger').hidden=page!=='usage' || !canOperate();
  $('#openBudgets').hidden=page!=='usage' || !canOperate();
  $('#pricingOpen').hidden=page!=='usage' || !isAdmin();
  render();
  window.scrollTo(0, 0);
  if(memberRoster.focusSelected())return;
  const profile=page==='apps' && appRoute()?.id && matchMedia('(max-width:800px)').matches && $('.appProfile');
  if(profile) profile.scrollIntoView({block:'start'});
  const heading=profile?.querySelector?.('h2') || $('#title');
  heading.tabIndex=-1;
  heading.focus({preventScroll:true});
}

function overview() {
  const { nodes, jobs } = pool;
  const roster=connectionRoster(),online=roster.reported.filter(n=>n.online);
  const ready=online.filter(n=>nodeStatus(n)==='online');
  const slots=ready.every(n=>Number.isSafeInteger(n.slots)&&n.slots>0)?ready.reduce((sum,n)=>sum+n.slots,0):'—';
  const capacity=ready.map(nodeFilter.capacity);
  const free=capacity.some(c=>c.state==='unverified')?'—':capacity.reduce((sum,c)=>sum+c.free,0);
  const count = key => pool.counts?.[key] ?? 0;
  const stats = [
    ['在线节点', online.length, roster.ids.length, roster.missing?roster.missing+' 台未报到':list(online, 'agents').length + ' 种智能体在线'],
    ['可用并发', free, slots, count('running') + ' 个任务执行中'],
    ['排队任务', count('queued'), null, count('review') + ' 个待核查'],
    ['已完成任务', count('succeeded'), null, '累计失败 ' + count('failed') + ' 个']
  ];
  if(isAdmin()&&!roster.reported.length)return welcome(roster.missing)+dutyPanel()+queueEntry('Overview');
  return `<section class="capacity"><div class="summary">${stats.map(([label,n,total,note]) =>
    `<div>${connectionStatTitle(label)||queueStatTitle(label)}<div class="figure">${n}${total===null?'':`<small> / ${total}</small>`}</div><p>${note}</p></div>`).join('')}</div></section>
    ${dutyPanel(roster.missing)}
    ${onboarding()}
    ${alertStrip()}
    <section class="panel block"><div class="sectionHead"><h2>节点负载</h2><div class="exNodeLinks">${loadLink()}<a href="#nodes">全部节点 ${icon('next')}</a></div></div>
      ${nodeCards(roster.reported.slice(0,6))}</section>
    <section class="panel block"><div class="sectionHead"><h2>最近任务</h2><a href="#jobs">全部任务 ${icon('next')}</a></div>
      ${jobTable(jobs.slice(0,8))}</section>`;
}

function meter(name, value) {
  const pct = Math.round(Number(value));
  return `<div class="meter">${name}<progress value="${pct}" max="100" aria-label="${name}" class="${pct >= 85 ? 'hot' : ''}"></progress>
    <span>${pct}%</span></div>`;
}

function spark(node, field, title) {
  const samples = node[field+'History'] || [];
  if (!node.online) return '<span class="offline-value">—</span>';
  const pts = samples.map((v,i) => [100-(samples.length-1-i)*4.25, 27-v*.24]);
  const line = pts.map(([x,y])=>x+','+y).join(' ');
  const [x,y] = pts.at(-1) || [100,27-node[field]*.24];
  const high = node[field] >= 85;
  return `<div class="spark ${field} ${high?'high':''}" title="${title} · 最近 ${samples.length} 次心跳">
    <span>${node[field]}%</span><svg viewBox="0 0 105 31" aria-hidden="true">
      <path d="M0 27H102" stroke="currentColor" opacity=".15" stroke-dasharray="2 2"/>
      ${pts.length>1?`<polygon points="${pts[0][0]},28 ${line} 100,28" fill="currentColor" opacity=".1"/>
        <polyline points="${line}" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/>`:''}
      <circle cx="${x}" cy="${y}" r="2.6" fill="currentColor"/>
    </svg></div>`;
}
function reportTable() {
  const rows=(pool.report || []).filter(r=>match(r.agent,r.department));
  if (!rows.length) return empty('暂无匹配的执行记录。任务回传后这里会显示用量。');
  const money=v=>v===null?'待核算':'$'+Number(v).toFixed(4);
  const grouped = new Map();
  for (const r of rows) {
    const total = grouped.get(r.department) || {department:r.department,agent:'部门合计',succeeded:0,failed:0,tokens:0,costUsd:0};
    if(r.uncertain)total.uncertain=(total.uncertain||0)+r.uncertain;
    for (const field of ['succeeded','failed','tokens','costUsd']) {
      total[field] = total[field]===null || r[field]===null ? null : total[field]+r[field];
    }
    grouped.set(r.department,total);
  }
  return `<section class="panel report"><div class="sectionHead"><h2>累计执行记录</h2></div>
    <p>${canOperate()?'累计记录使用当前部门映射与单价重算。用量月报保留领取时的部门与单价。':'按当前筛选的回传记录统计。'}结果不明单列在失败次数下方。用量或单价缺失时，费用显示为待核算。</p>
    <div class="reportRows"><div><span>部门</span><span>智能体</span><span>成功</span><span>失败</span><span>Token</span><span>预估费用</span></div>
    ${[...grouped.values(),...rows].map(r=>`<div><span>${esc(r.department)}</span><strong>${esc(r.agent)}</strong><span>${r.succeeded}</span><span>${r.failed}${r.uncertain?'<small>不明 '+r.uncertain+'</small>':''}</span><span>${r.tokens?.toLocaleString()??'—'}</span><span>${money(r.costUsd)}</span></div>`).join('')}</div></section>`;
}

function jobAction(job) {
  if (role() === 'viewer') return '';
  const guarded=(verb,label)=>`<button type="button" class="simple" data-action="${verb}" data-id="${esc(job.id)}" data-attempt="${job.attempts}">${label}</button>`;
  if (job.status === 'queued') return guarded('cancel','取消');
  if (job.status==='pending' && isAdmin() && job.appId) return action('appReview',job.id,'审批');
  if(job.requiresReview)return isAdmin()?action('businessReview',job.id,'业务核查'):'';
  const resolve = isAdmin() && job.status==='review' ? action('resolveJob',job.id,'核查结案') : '';
  const retry = canOperate() && !job.appId && !job.retryBlocked && ['failed','review'].includes(job.status) ? guarded('retry','重试') : '';
  return resolve + retry;
}

// A queued retry can retain the previous attempt's routing metadata internally.
const awaitingDispatch = job => !job.resolution && ['queued','pending','cancelled'].includes(job.status);
const actualAgent = job => role()==='employee' || awaitingDispatch(job) ? '' : job.assignedAgent;
const actualNode = job => role()==='employee' || awaitingDispatch(job) ? '' : job.node;
const agentLabel = job => role()==='employee' ? employeeLabel(job.byRole)+' · '+job.agent : actualAgent(job) || (job.byRole?'角色 '+job.agent:job.agent);
const nodeLabel = job => actualNode(job) || (job.status==='queued'?'待分配':'—');
function jobTable(jobs) {
  const employee=role()==='employee';
  if (!jobs.length) return empty(pool.jobs.length ? '没有匹配的任务' : role() === 'viewer' ? '暂无任务' : '暂无任务。点击「新建任务」提交第一条指令。');
  return `<div class="panel table${employee?' epJobs':''}"><table>
    <thead><tr><th>${role()==='viewer'?'任务 ID':'任务指令'}</th><th>状态</th><th>${employee?'派单目标':'智能体'}</th><th ${employee?'hidden':''}>执行节点</th><th>提交时间</th><th>操作</th></tr></thead>
    <tbody>${jobs.map(j => `
      <tr>
        <td>${action('job', j.id, esc(role()==='viewer'?j.id:String(j.prompt || j.id).slice(0,160)))}${resultHint(j)}${jobNote(j)}</td>
        <td>${pill(j.status)}</td>
        <td title="${esc(j.byRole?'路由角色 '+j.agent:'指定智能体')}">${esc(agentLabel(j))}</td>
        <td ${employee?'hidden':''}>${employee?'':esc(nodeLabel(j))}</td>
        <td title="${date(j.createdAt)}">${submissionTime(j.createdAt)}</td>
        <td>${jobAction(j)}${action('job', j.id, '详情')}</td>
      </tr>`).join('')}</tbody></table></div>`;
}

function render(force=false) {
  receipts.sync();
  updateScheduleEntry();
  const { jobs, nodes, events } = pool;
  if (isAdmin() && page==='overview') {
    $('#create').hidden=!nodes.length;
    $('#addDevice').hidden=!nodes.length;
  }
  if(page==='nodes'&&deviceId&&deviceTab==='agents'&&findNode(deviceId)){
    return memberRoster.render(findNode(deviceId),nodeManagement());
  }
  memberRoster.clear();
  let html;
  switch (page) {
    case 'marketplace': return renderMarketplace(force===true);
    case 'analytics': return renderAnalytics(force===true);
    case 'messages': return renderMessages(force===true);
    case 'workbench': return renderWorkbench(force===true);
    case 'overview': html = overview(); break;
    case 'staff': return renderStaff();
    case 'teams': return renderTeams(force===true);
    case 'models': return renderModels();
    case 'skillMarket': return renderSkillMarket();
    case 'remote': return renderRemoteCenter();
    case 'automation': return renderAutomation(force===true);
    case 'studio': return renderStudio();
    case 'knowledge': return renderKnowledgeCenter();
    case 'drive': return renderDrive();
    case 'chat': return renderConversations();
    case 'agents': return renderDirectory();
    case 'nodes': if (!deviceId) return nodeList.render();
      html = nodeManagement(); break;
    case 'coverage': return renderCoverage();
    case 'connections': return renderConnections();
    case 'certificates': return renderCertificateMonitor();
    case 'openclaw': return renderOpenClaw(force===true);
    case 'management': return renderManagement(force===true);
    case 'commands': return renderOperations();
    case 'operationBatches': return renderOperationBatches();
    case 'users': html = organizationPage(); break;
    case 'apiCenter': return renderApiCenter();
    case 'appOrders': return renderAppOrders();
    case 'apps': html = appsPage(); break;
    case 'workflows': return renderFlows();
    case 'files': return renderLibrary();
    case 'jobs': html = progressEntry() + queueEntry('Jobs') + jobQueueView(); break;
    case 'sent': return renderSent();
    case 'following': return renderFollowing();
    case 'results': return renderResults();
    case 'progress': return renderProgress();
    case 'load': return renderLoad();
    case 'executions': return renderExecutions();
    case 'queue': return renderQueueAnalysis();
    case 'usage': html = reportTable(); break;
    case 'events': {
      const logs = events.filter(e => match(e.kind, e.detail));
      html = logs.length ? '<div class="panel logs">' + logs.map(e =>
        `<div><time>${date(e.at)}</time><strong>${esc(e.kind)}</strong><span>${esc(e.detail)}</span></div>`
      ).join('') + '</div>' : empty('暂无匹配的记录');
    }
  }
  // A changing device header must not steal focus from its history filters.
  const focusedOperation=operationsSession&&document.activeElement.closest('#opPage')?document.activeElement:null;
  update($('#content'), html);
  if (page === 'nodes') {
    if (deviceId && deviceTab==='commands') renderOperations(deviceId);
    if(focusedOperation?.isConnected&&document.activeElement!==focusedOperation)focusedOperation.focus({preventScroll:true});
  }
  if (page === 'apps') syncAppNavigation();
}

// Keep text selections, focus and scroll position across unchanged poll results.
const views = new WeakMap(), viewRoots = new WeakMap();
function update(element, html) {
  // Some modules mount their own DOM. A matching string alone cannot tell us
  // whether the previous view is still mounted after a round trip.
  const cached=views.get(element);
  if(cached && cached.html===html && viewRoots.get(element.firstElementChild||element.firstChild)===cached)return;
  const focused = element.contains(document.activeElement) ? document.activeElement.dataset : null;
  const alerts=element.id==='content'&&page==='overview'&&element.querySelector(':scope > .alerts details[open]');
  const rdHelp=element.id==='content'&&page==='nodes'&&deviceId&&element.querySelector('.rdHelp[open]')?.dataset.node===deviceId;
  const scrolls = new Map([...element.querySelectorAll('[data-scroll-key]')].map(box=>[box.dataset.scrollKey,box.scrollTop]));
  element.innerHTML = html;
  const root=element.firstElementChild||element.firstChild;
  if(root){
    const snapshot={html};
    views.set(element,snapshot);
    viewRoots.set(root,snapshot);
  }else views.delete(element);
  if(alerts)element.querySelector('.alerts details')?.setAttribute('open','');
  if(rdHelp)element.querySelector('.rdHelp')?.setAttribute('open','');
  for (const box of element.querySelectorAll('[data-scroll-key]')) box.scrollTop = scrolls.get(box.dataset.scrollKey) || 0;
  if (focused?.action) {
    const previous = [...element.querySelectorAll('button')].find(button =>
      button.dataset.action === focused.action && button.dataset.id === focused.id);
    previous?.focus({preventScroll: true});
  }
}

// Orders can share a request ID across applications. Only show content
// from the exact job, app, capability and original request the admin chose.
function openAppOrder(row,kind){
  if(page!=='appOrders'||!pool||!isAdmin()||!appOrdersSession||!operationOnline()||
    activeToken!==sessionStorage.getItem(tokenKey)||!validRef(row?.id)||
    ![row.appId,row.requestId,row.capability].every(id=>typeof id==='string'&&portalId.test(id)))return;
  const {id,appId,capability,requestId}=row;
  if(kind==='decision')return openApprovals(appId,{id,appId,capability,requestId},row.status!=='pending');
  if(kind==='detail')return openScopedDetail(id,{fromOrder:{appId,capability,requestId,session:appOrdersSession}});
}
function closeAppOrderDetail(){
  if(selected?.fromOrder)clearScopedDetail();
}
document.addEventListener('visibilitychange',()=>{if(document.hidden)closeAppOrderDetail();});
window.addEventListener('pagehide',closeAppOrderDetail);
window.addEventListener('storage',e=>{if(e.key===tokenKey||e.key===null)closeAppOrderDetail();});

// A task opened above another view can be dismissed before its read finishes.
// Releasing the source also releases its detail, trajectory and late output.
function openScopedDetail(id,origin){
  const body=$('#detailBody');
  views.delete(body);
  body.innerHTML='<p role="status">正在读取任务详情…</p>';
  $('#detailTitle').textContent='任务详情';
  selected={type:'job',id,...origin};
  $('#detail').showModal();
  return showDetail(true);
}
function clearScopedDetail(){
  resetAttempts();
  selected=null;
  $('#detail').close();
  views.delete($('#detailBody'));
  $('#detailBody').replaceChildren();
}

async function showDetail(explicit=false) {
  const target = selected;
  if (!target) return;
  if (role()==='employee') return showPersonalDetail(target,explicit);
  const {id} = target;
  let data;
  if (role() === 'viewer') data = pool.jobs.find(j => j.id === id);
  else {
    if(!explicit&&target.reading)return;
    const read=target.read=(target.read||0)+1;
    target.reading=true;
    // Receipt lookups leave the list editable until the first read finishes.
    // A later poll must not reopen the detail after it has been dismissed.
    const scoped=target.fromOrder||target.fromFollowing||target.fromSent||target.fromQuick||target.fromResults||target.fromLedger;
    const keepOpen=scoped||(target.fromReceipt&&$('#detail').open);
    const current=()=>selected===target&&target.read===read&&(!keepOpen||$('#detail').open)&&
      (!target.fromLedger||ledgerSession===target.fromLedger&&target.fromLedger.dialog.open);
    try { data = await request('jobs/' + encodeURIComponent(id)); }
    catch (err) {
      if(current()){
        if(scoped||target.fromReceipt)clearScopedDetail();
        if(err.message)toast(err.status?err.message:'无法读取任务详情，请检查网络后重试。');
      }
      return;
    }finally{
      if(target.read===read)target.reading=false;
    }
    if(!current())return;
    if((scoped||target.fromReceipt)&&data?.id!==id){
      clearScopedDetail();
      return toast('任务详情不匹配，请重新读取。');
    }
  }
  if(target.fromOrder){
    const origin=target.fromOrder;
    if(origin.session!==appOrdersSession||!operationOnline()||!isAdmin()||activeToken!==sessionStorage.getItem(tokenKey)||
      data?.appId!==origin.appId||data.appRequestId!==origin.requestId||data.capability!==origin.capability){
      clearScopedDetail();
      return toast('工单与任务信息不匹配，请重新查询。');
    }
  }
  if(target.fromReceipt&&!appReceiptSession?.matches(data))return clearScopedDetail();
  if (!data) return $('#detail').close();
  const rows = fields => '<dl>' + Object.entries(fields)
    .map(([key, value]) => `<dt>${key}</dt><dd>${esc(value)}</dd>`).join('') + '</dl>';
  $('#detailTitle').textContent = '任务详情';
  const j = data;
  // Search can open a pending job outside both the recent jobs and approval
  // preview. Keep only its routing identity for the separate live review.
  target.pendingApp=isAdmin()&&j.id===id&&j.status==='pending'&&j.appId?
    {id,appId:j.appId,capability:j.capability,requestId:j.appRequestId}:null;
  const trace=canOperate()?button('attempts',j.id,icon('flow')+'执行轨迹'):'';
  const schedule=j.scheduleId?button('schedule',j.scheduleId,icon('clock')+'查看计划'):'';
  const business=canOpen('marketplace')&&itemId.test(j.marketplaceRun||'')?`<a href="#marketplace/${j.marketplaceRun}">查看应用 · ${esc(j.marketplaceStep)}</a>`:'';
  const canvas=canOpen('studio')&&itemId.test(j.studioRun||'')?`<a href="#studio/${j.studioRun}">查看画布 · ${esc(j.studioStep)}</a>`:'';
  const workflow=canOperate()&&itemId.test(j.workflowId||'')?
    button('workflow',j.workflowId,icon('flow')+'查看工作流'):'';
  const decision=isAdmin()&&j.appId&&j.status!=='pending'?
    `<button type="button" data-action="appDecision" data-id="${esc(j.id)}" data-app="${esc(j.appId)}">审批记录</button>`:'';
  const html = '<div class="detailState">'+pill(j.status)+followToggle(j)+trace+schedule+workflow+canvas+business+decision+'</div>'+reuseDetail(j)+handoffDetail(j) + rows({
      ...(j.scheduleDueAt!=null?{'定时派单':date(j.scheduleDueAt)+'（本地时间）'}:{}),
      ...(workflow?{'工作流步骤':j.workflowStep+' / '+j.workflowTotal}:{}),
      ...(j.reliability?{'任务策略':j.reliability.label,'业务编号':j.reliability.businessId||'未设置',
        '业务核查':j.reliability.decision||(j.reliability.protected?'禁止自动重试':'按调度选项执行')}:{}),
      '任务 ID': j.id, ...(j.appId?{'来源应用':j.appId,'应用能力':j.capability,...(isAdmin()&&j.appRequestId?{'原请求号':j.appRequestId}:{})}:{}),
      ...(j.waitReason && ['pending','queued'].includes(j.status)?{'等待原因':j.waitReason}:{}),
      '派单方式': j.byRole?'按角色 '+j.agent:'指定智能体',
      '智能体': actualAgent(j) || (j.byRole ? (j.status==='queued'?'待分配':'—') : j.agent), '执行节点': nodeLabel(j),
      '节点要求': j.pin || '自动调度', '标签要求': j.tag || '不限', '优先级': j.priority,
      '所需技能': j.skill || '不限', '独占桌面': j.desktop ? '是' : '否',
      ...(j.retryBlocked && canOperate()?{'重试限制':j.retryBlocked}:{}),
      '执行次数': j.attempts + ' 次（自动尝试上限 ' + j.maxAttempts + '）', '超时限制': j.timeoutSec + ' 秒',
      '失联或结果不明': j.safeToReplay ? '剩余次数内重派' : '待核查', '提交时间': date(j.createdAt), '上次更新': date(j.updatedAt)
    }) + (role() === 'viewer' ? '<p>只读角色不显示任务正文和执行结果。</p>' :
      '<h3>任务指令</h3><pre>' + esc(j.prompt) + '</pre>' + (j.status==='succeeded'?resultText(j):'<h3>' + (awaitingDispatch(j) && j.attempts ? '上次尝试' : '执行结果') + '</h3><pre>' +
      esc(j.output || '暂无结果') + '</pre>')) +
    (isAdmin()&&j.reconciliation?.length?'<h3>最近核查记录</h3>'+j.reconciliation.map(e=>'<p>'+esc(date(e.at)+' · '+e.label+' · '+e.actor+' · '+e.note)+'</p>').join(''):'')+
    (j.resolution && canOperate() ? '<h3>已核查结案</h3>' + rows({
      '核查人':j.resolution.actor, '结案时间':date(j.resolution.at), '核查说明':j.resolution.note
    }) : '') + '<div class="tools">'+(canOperate()&&j.status==='queued'?button('diagnose',j.id,'派单诊断'):'')+jobAction(j)+'</div>';
  update($('#detailBody'), html);
  if (!$('#detail').open) $('#detail').showModal();
}

function compose(knowledge = '', targetAgent = '', employeeTarget, draft, handoff) {
  if(submitting){toast('正在同步提交结果，请稍后再新建任务');return false;}
  if(!receipts.mayCompose())return false;
  clearJobHandoff();
  personalDrafts.reset();
  resetReuse();
  const { nodes } = pool;
  const employee = role() === 'employee';
  resetEmployeeComposer();
  const agents = employee ? [] : list(nodes, 'agents');
  form.reset();
  jobPolicy(true);
  resetFirstAgent();
  delete form.dataset.queueDemo;
  $('#testNote').hidden=true;
  form.dataset.requestId = crypto.randomUUID();
  $('#scheduling').open = false;
  $('#formError').textContent = '';
  $('#agentList').innerHTML = agents.map(a => option(a, a)).join('');
  $('#tagList').innerHTML = list(nodes, 'tags').map(a => option(a, a)).join('');
  form.elements.agent.value = agents.includes('main') ? 'main' : (agents[0] || 'main');
  form.elements.pin.innerHTML = option('', '自动调度') +
    nodes.map(n => option(n.id, n.id + ' · ' + nodeStates[nodeStatus(n)])).join('');
  $('#scheduling').hidden = employee;
  $('#jobPreflight').hidden = !canOperate();
  form.elements.pin.closest('.pair').hidden=employee;
  if (deviceId && canOperate()) {
    form.elements.pin.value = deviceId;
    const candidates = usableAgents(findNode(deviceId));
    if (candidates.length) form.elements.agent.value = candidates[0];
    if (targetAgent) form.elements.agent.value = targetAgent;
  }
  if(employee)showEmployeeComposer(employeeTarget);
  else {
    const offered=routeSuggestions();
    if (!targetAgent && offered.length && !offered.includes(form.elements.agent.value)) form.elements.agent.value=offered[0];
  }
  if(draft)fillReuse(draft);
  displayKnowledge(knowledge,draft?.knowledge);
  startJobHandoff(handoff);
  availability();
  $('#composer').showModal();
  return true;
}

function availability() {
  syncFirstAgent();
  syncReusePin();
  personalDrafts.sync();
  if (role() === 'employee') {
    employeeComposer?.sync();
    return;
  }
  const compatible = routeCandidates();
  const skill = form.elements.skill.value.trim();
  const names = [...new Set(compatible.flatMap(pair=>pair.skills))].sort();
  update($('#skillList'),selectItems(names));
  const candidates = compatible.filter(({node,skills})=>nodeStatus(node)==='online' && (!skill || skills.includes(skill)));
  const nodes = new Set(candidates.map(c=>c.node.id));
  $('#availability').textContent = candidates.length ?
    `初步匹配 ${nodes.size} 台在线设备、${candidates.length} 个智能体。无需填写指令即可预检空闲并发。` :
    '暂无匹配的在线设备，可预检具体原因。';
}

$('#reliabilityKind').onchange=()=>jobPolicy();
form.addEventListener('input', () => { form.dataset.requestId = crypto.randomUUID(); availability(); });
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (submitting||!$('#composer').open||!checkReuse()||!personalDrafts.canSubmit()) return;
  if(form.dataset.guided&&!syncFirstAgent()){
    $('#formError').textContent='请先核对设备状态并选择本机可用的智能体。';
    $('#firstAgent').focus();
    return;
  }
  const reliability=jobPolicy();
  let job = Object.fromEntries(new FormData(form));
  job.safeToReplay = form.elements.safeToReplay.checked;
  job.prompt = job.prompt.trim();
  if (!job.prompt) {
    $('#formError').textContent = '请填写任务指令';
    return;
  }
  if (!job.tag) delete job.tag;
  if (!job.pin) delete job.pin;
  for (const key of ['priority', 'timeoutSec', 'maxAttempts']) job[key] = Number(job[key]);
  if (role() === 'employee') {
    const byRole=job.byRole==='role';
    if (!employeeAllowed(job.agent,byRole)) {
      employeeComposer?.sync();
      $('#formError').textContent = '派单目标未获授权，请重新选择岗位或智能体。';
      return;
    }
    job = {agent: job.agent, byRole, prompt: job.prompt};
  } else {
    job.byRole = form.elements.byRole.value==='role';
    job.desktop = form.elements.desktop.checked;
    job.skill = job.skill.trim();
    if (!job.skill) delete job.skill;
    else if (!routeCandidates().some(pair=>pair.skills.includes(job.skill))) {
      $('#scheduling').open = true;
      $('#formError').textContent = '没有符合条件且技能已启用并验证可用的节点，请检查技能名称和调度范围。';
      form.elements.skill.focus();
      return;
    }
  }
  if(reliability){
    if(reliability.businessId&&!portalId.test(reliability.businessId)){
      $('#jobReliability').open=true;
      $('#formError').textContent='业务编号以字母或数字开头，仅允许英文字母、数字、下划线与短横线。';
      $('#businessId').focus();return;
    }
    job.reliability=reliability;
    if(form.elements.maxAttempts.disabled&&role()!=='employee'){job.maxAttempts=1;job.safeToReplay=false;}
  }
  const title=$('#jobTitle').value.trim();
  if(title){
    if(!executionSafe(title)||title.length>40||!title.isWellFormed()){
      $('#formError').textContent='请使用不含凭据的个人标题，最多 40 个字符。';
      $('#jobTitle').focus();return;
    }
    job.title=title;
  }
  const knowledge = selectedKnowledge();
  if (knowledge.length) job.knowledge = knowledge;
  const handoff=jobHandoffValue();
  if(handoff){
    if(handoff.publish&&!validArtifactName(handoff.publish)){
      $('#formError').textContent='请核对产出文件名和后缀，不能含路径、控制字符或首尾空格。';
      return;
    }
    // The context may have changed after the last source was selected.
    const {problem}=handoffBudget([currentJobHandoff.metadata()],handoff.context?.length);
    if(problem){
      $('#formError').textContent=problem;
      return;
    }
    if(knowledge.some(ref=>handoff.files.includes(ref.id||ref))){
      $('#formError').textContent='同一份资料不能同时作为知识引用和交接资料，请移除一处。';
      return;
    }
    job.handoff=handoff;
  }
  if (!checkKnowledgeBudget()) return;
  attachReuse(job);
  personalDrafts.attach(job);
  const button = form.querySelector('[type=submit]');
  submitting = button.disabled = form.inert = true;
  const guided=!!form.dataset.guided,origin=location.hash;
  const queueDemo=pool.demo&&page==='queue'&&!!form.dataset.queueDemo;
  const employeeView=employeeComposer;
  try {
    const receipt=await receipts.send(job);
    if(!receipt)return;
    $('#composer').close();
    toast('任务已提交');
    if (page === 'jobs') {
      openHistory('clear');
    } else if (!guided && !queueDemo && page !== 'overview') location.hash = 'jobs';
    await refresh();
    if (guided && pool && receipts.current(receipt.id) && !document.hidden && $('#warning').hidden &&
        location.hash===origin && !document.querySelector('dialog[open]')) {
      delete form.dataset.guided;
      await openScopedDetail(receipt.id,{fromSent:true});
    }
  } catch (error) {
    if(employeeView && employeeView!==employeeComposer)return;
    $('#formError').textContent = error.message || '提交失败，请核实任务队列。';
    if(employeeView && [403,409].includes(error.status))await refresh(false);
  } finally {
    submitting = button.disabled = form.inert = false;
  }
});

document.addEventListener('click', async event => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const {action: verb, id} = button.dataset;
  if (verb === 'close' && submitting && button.closest('#editor,#composer')) return;
  if (verb === 'close' && button.closest('#composer') && personalDrafts.preventLoss()) return;
  if (verb === 'close') return button.closest('dialog').close();
  if (verb === 'node') { location.hash = 'nodes/'+encodeURIComponent(id); return; }
  if(verb==='businessReview'&&isAdmin()&&itemId.test(id)){
    clearScopedDetail();
    location.hash='#management/reliability/'+id;
    return;
  }
  if (verb === 'attempts') return openAttempts(id);
  if (verb === 'workflow' && canOperate() && itemId.test(id)) {
    $('#detail').close();
    selected=null;
    if(flowSession?.showing(id))return;
    const target='#workflows/'+id;
    if(location.hash===target)return flowSession?.inspect(id);
    location.hash=target;
    return;
  }
  if (verb === 'schedule') {
    $('#detail').close();
    selected=null;
    return openSchedules(id);
  }
  if (verb === 'job') {
    selected = {type: verb, id, fromSchedule:!!button.closest('#schedulesDialog'),fromFlow:!!button.closest('#flowDialog'),
      fromReceipt:!!button.closest('#receiptsDialog')};
    return showDetail();
  }
  if (submitting) return;
  if (!['revoke','cancel','retry','pause','resume'].includes(verb)) {
    return handleWorkspaceAction(button).catch(error=>toast(error.message));
  }
  if (verb==='revoke' && !confirm('注销设备会使令牌失效并取消该节点的指定排队任务。请确认已停止 Worker，继续注销吗？')) return;
  if (verb === 'retry' && !confirm('前一次执行可能已产生实际影响。请先核查结果，确定要重新执行吗？')) return;
  if (verb === 'cancel' && !confirm('确定取消这条排队中的任务吗？')) return;
  const path = ['cancel', 'retry'].includes(verb) ? 'jobs' : 'nodes';
  const personalCancel=verb==='cancel'&&role()==='employee';
  const account=activeToken,origin=selected;
  submitting = button.disabled = true;
  try {
    const changes=path==='jobs'&&button.dataset.attempt!==undefined?{expectedAttempt:Number(button.dataset.attempt)}:{};
    await request(`${path}/${encodeURIComponent(id)}/${verb}`, changes);
    if(account!==activeToken)return;
    if(!personalCancel||selected===origin)$('#detail').close();
    if (verb==='revoke') location.hash = 'nodes';
    toast({revoke:'已注销设备',retry: '已重新排队', cancel: '已取消任务', pause: '已暂停接单，已有任务继续执行', resume: '已恢复接单'}[verb]);
    await refresh();
  } catch (error) {
    if(account!==activeToken)return;
    if(verb==='resume'||verb==='pause'){
      // The device can enter maintenance between rendering and tapping.
      // Re-read the controller once, even when the response was lost.
      await refresh(false);
      if(account===activeToken)toast(error.status?error.message:'接单状态变更未确认，请核对设备和运维记录。');
      return;
    }
    if(personalCancel){
      if(selected===origin)$('#detail').close();
      toast('取消未确认，请核对最新任务状态。');
      await refresh();
      return;
    }
    $('#detail').close();
    if (error.message) toast(error.message);
  } finally {
    submitting = button.disabled = false;
  }
});

$('#detail').addEventListener('close', () => {
  if($('#detail').open)return;
  if(selected?.fromOrder||selected?.fromSent||selected?.fromReceipt||selected?.fromQuick||selected?.fromResults||selected?.fromLedger)return clearScopedDetail();
  if($('#pgDetail')||$('#pgDetailError')||$('#detailBody .resultText, #detailBody [data-reuse], #reuseUnavailable, #reuseOrigin')){
    views.delete($('#detailBody'));
    $('#detailBody').replaceChildren();
  }
  selected = null;
});
$('#composer').addEventListener('close',()=>{
  if(!$('#composer').open){
    clearJobHandoff();
    personalDrafts.reset();
    form.elements.prompt.value='';
    jobPolicy(true);
    $('#jobTitle').value='';
    resetFirstAgent();
    clearKnowledge();
    resetReuse();
    resetEmployeeComposer();
  }
});
$('#login').addEventListener('submit', async event => {
  event.preventDefault();
  const input = event.currentTarget.elements.token;
  const button = event.currentTarget.querySelector('button');
  sessionStorage.setItem(tokenKey, input.value.trim());
  input.value = '';
  button.disabled = true;
  await refresh();
  button.disabled = false;
});
$('#retrySession').onclick=()=>refresh();
$('#forgetSession').onclick=$('#logout').onclick = () => {
  history.replaceState(null,'',location.pathname);
  signOut();
};
$('#reload').onclick = async()=>{
  const origin=location.hash;
  if(await refresh() && location.hash===origin && pool && $('#warning').hidden &&
      !$('#tmError')?.textContent&&!$('#ocState')?.textContent&&!$('#mbError')?.textContent)
    toast('已刷新 · '+clock(pool.now));
};
$('#create').onclick = () => compose();
$('#openSchedules').onclick = () => openSchedules();
$('#openLedger').onclick = () => openLedger();
$('#openBudgets').onclick = () => openBudgets();
$('#teamLink').onclick=()=>{location.hash='teams';};
$('#pricingOpen').onclick = () => openPricing();
$('#openAudit').onclick = () => openAudit();
$('#search').oninput = render;
$('#status').onchange = () => { if(page==='jobs') return jobStatusChanged(); if(page==='apps')return filterApps(); resetHistory(); render(); };
const approvalNotices=initializeApprovalNotices();
const expiryNotices=initializeExpiryNotices();
const outageNotices=initializeOutageNotices();
const receipts=initializeReceipts();
const personalDrafts=initializeDrafts();
initializeTemplates();
initializeOnboarding();
initializeWorkspace();
initializeRouting();
initializeReuse();
initializeLibrary();
initializeQuick();
window.addEventListener('hashchange',event=>{if(!scheduleSession?.navigating?.(event)&&!personalDrafts.navigating(event))route();});
refresh();
setInterval(() => { if (!document.hidden && pool && !syncing && !submitting) refresh(false); }, 3000);
