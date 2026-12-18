'use strict';

const $ = selector => document.querySelector(selector);
const tokenKey = 'clawpoolToken';
const titles = { overview: '集群概览', nodes: '节点管理', jobs: '任务队列', usage: '用量统计', events: '操作日志' };
const states = { queued: '排队中', running: '执行中', review: '待核查', succeeded: '已完成', failed: '失败', cancelled: '已取消' };
const nodeStates = { online: '在线', paused: '已暂停', offline: '离线' };
let pool, page, selected, toastTimer, version = 0, syncing = false, submitting = false;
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
const option = (value, name) => `<option value="${esc(value)}">${esc(name)}</option>`;
const empty = message => `<div class="panel empty">${message}</div>`;
const action = (verb, id, label) =>
  `<button class="simple" data-action="${verb}" data-id="${esc(id)}">${label}</button>`;
const pill = status =>
  `<span class="pill ${esc(status)}"><span class="dot"></span>${esc(states[status] || nodeStates[status])}</span>`;
const nodeStatus = n => !n.online ? 'offline' : n.paused ? 'paused' : 'online';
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
  version++;
  sessionStorage.removeItem(tokenKey);
  pool = selected = null;
  for (const dialog of document.querySelectorAll('dialog')) dialog.close();
  form.reset();
  form.elements.pin.replaceChildren();
  $('#agentList').replaceChildren();
  $('#tagList').replaceChildren();
  $('#content').replaceChildren();
  $('#detailBody').replaceChildren();
  $('#search').value = '';
  $('#shell').hidden = true;
  $('#auth').hidden = false;
  $('#authError').textContent = message;
  $('#login').elements.token.focus();
}

async function request(path, body) {
  const token = sessionStorage.getItem(tokenKey);
  const headers = token ? { Authorization: 'Bearer ' + token } : {};
  if (body) headers['Content-Type'] = 'application/json';
  if (path === 'jobs' && body) headers['Idempotency-Key'] = form.dataset.requestId;
  const response = await fetch('/api/' + path, {
    headers, method: body ? 'POST' : 'GET', body: JSON.stringify(body),
    cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(12000)
  });
  if (response.status === 401 && token === sessionStorage.getItem(tokenKey)) {
    const reason = token ? '管理令牌无效或已过期' : '';
    signOut(reason);
    throw new Error(reason);
  }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '请求失败，请重试');
  return result;
}

async function refresh() {
  const ticket = ++version;
  syncing = true;
  $('#reload').disabled = true;
  try {
    const data = await request('state');
    if (ticket !== version) return;
    const initial = !pool;
    pool = data;
    $('#auth').hidden = true;
    $('#shell').hidden = false;
    $('#warning').hidden = true;
    $('#mode').classList.toggle('sim',pool.demo);
    $('#mode').textContent = pool.demo ? '模拟环境' : '管理员';
    $('#logout').hidden = pool.demo;
    $('#syncText').textContent = '已同步 · ' + clock(pool.now);
    $('.sync').classList.remove('stale');
    if (initial) route();
    else render();
    if ($('#composer').open) availability();
    if ($('#detail').open) showDetail();
  } catch (error) {
    if (ticket !== version) return;
    if (!pool) signOut('连接失败，请检查服务状态或管理令牌。');
    else {
      $('#warning').textContent = '同步失败，当前显示上次获取的数据。正在重连…';
      $('#warning').hidden = false;
      $('.sync').classList.add('stale');
    }
  } finally {
    syncing = false;
    $('#reload').disabled = false;
  }
}

function route() {
  if (!pool) return;
  $('#detail').close();
  page = Object.hasOwn(titles, location.hash.slice(1)) ? location.hash.slice(1) : 'overview';
  $('#title').textContent = titles[page];
  document.title = titles[page] + ' · ClawPool';
  for (const link of document.querySelectorAll('nav a')) {
    if (link.hash === '#' + page) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  $('#filters').hidden = page === 'overview';
  $('#search').value = '';
  $('#search').placeholder = { nodes: '搜索节点、智能体或标签', jobs: '搜索最近 200 个任务', usage: '搜索部门或智能体', events: '搜索最近 200 条日志' }[page] || '';
  $('#status').hidden = page === 'events' || page === 'usage';
  $('#status').innerHTML = option('', '全部状态') + Object.entries(page === 'nodes' ? nodeStates : states)
    .map(([id, label]) => option(id, label)).join('');
  render();
  window.scrollTo(0, 0);
}

function overview() {
  const { nodes, jobs } = pool;
  const online = nodes.filter(n => n.online);
  const ready = online.filter(n => !n.paused);
  const slots = ready.reduce((sum, n) => sum + n.slots, 0);
  const free = ready.reduce((sum, n) => sum + Math.max(0,n.slots-n.active), 0);
  const count = key => pool.counts?.[key] ?? 0;
  const stats = [
    ['在线节点', online.length, nodes.length, list(online, 'agents').length + ' 种智能体在线'],
    ['可用并发', free, slots, count('running') + ' 个任务执行中'],
    ['排队任务', count('queued'), null, count('review') + ' 个待核查'],
    ['已完成任务', count('succeeded'), null, '累计失败 ' + count('failed') + ' 个']
  ];
  return `<section class="capacity"><div class="summary">${stats.map(([label,n,total,note]) =>
    `<div><span>${label}</span><div class="figure">${n}${total===null?'':`<small> / ${total}</small>`}</div><p>${note}</p></div>`).join('')}</div></section>
    <section class="panel block"><div class="sectionHead"><h2>节点负载</h2><a href="#nodes">全部节点 ${icon('next')}</a></div>
      ${nodeCards(nodes.slice(0,6))}</section>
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
function nodeCards(nodes) {
  if (!nodes.length) return empty(pool.nodes.length ? '没有匹配的节点' : '暂无节点。点击「接入设备」注册第一台 Mac。');
  return `<div class="panel rack">
    <div class="rackrow rackhead"><span>设备</span><span>状态</span><span>智能体</span><span>CPU</span><span>内存</span><span>并发占用</span><span>操作</span></div>
    ${nodes.map(n=>`<div class="rackrow">
      <div class="deviceName"><svg class="device ${nodeStatus(n)}" aria-hidden="true"><use href="#mini"/></svg>
        ${action('node',n.id,esc(n.id))}</div>
      ${pill(nodeStatus(n))}
      <div class="roles" title="${esc(n.agents.join('、'))}">${esc(n.agents.slice(0,2).join('、'))}${n.agents.length>2?' +'+(n.agents.length-2):''}</div>
      <div class="telemetry" data-label="CPU">${spark(n,'cpu','CPU')}</div>
      <div class="telemetry" data-label="内存">${spark(n,'memory','内存')}</div>
      <div class="slotcount" data-label="并发"><strong>${n.active}</strong> / ${n.slots}</div>
      ${action(n.paused?'resume':'pause',n.id,n.paused?'恢复接单':'暂停接单')}
    </div>`).join('')}</div>`;
}

function reportTable() {
  const rows=(pool.report || []).filter(r=>match(r.agent,r.department));
  if (!rows.length) return empty('暂无匹配的执行记录。任务回传后这里会显示用量。');
  const money=v=>v===null?'待核算':'$'+Number(v).toFixed(4);
  const grouped = new Map();
  for (const r of rows) {
    const total = grouped.get(r.department) || {department:r.department,agent:'部门合计',succeeded:0,failed:0,tokens:0,costUsd:0};
    for (const field of ['succeeded','failed','tokens','costUsd']) {
      total[field] = total[field]===null || r[field]===null ? null : total[field]+r[field];
    }
    grouped.set(r.department,total);
  }
  return `<section class="panel report"><div class="sectionHead"><h2>累计执行记录</h2></div>
    <p>按当前筛选的执行记录统计。用量或单价缺失时，费用显示为待核算。</p>
    <div class="reportRows"><div><span>部门</span><span>智能体</span><span>成功</span><span>失败</span><span>Token</span><span>预估费用</span></div>
    ${[...grouped.values(),...rows].map(r=>`<div><span>${esc(r.department)}</span><strong>${esc(r.agent)}</strong><span>${r.succeeded}</span><span>${r.failed}</span><span>${r.tokens?.toLocaleString()??'—'}</span><span>${money(r.costUsd)}</span></div>`).join('')}</div></section>`;
}

function jobAction(job) {
  if (job.status === 'queued') return action('cancel', job.id, '取消');
  if (['failed', 'review'].includes(job.status)) return action('retry', job.id, '重试');
  return '';
}

function jobTable(jobs) {
  if (!jobs.length) return empty(pool.jobs.length ? '没有匹配的任务' : '暂无任务。点击「新建任务」提交第一条指令。');
  return `<div class="panel table"><table>
    <thead><tr><th>任务指令</th><th>状态</th><th>智能体</th><th>执行节点</th><th>提交时间</th><th>操作</th></tr></thead>
    <tbody>${jobs.map(j => `
      <tr>
        <td>${action('job', j.id, esc(j.prompt.slice(0, 160)))}</td>
        <td>${pill(j.status)}</td>
        <td>${esc(j.agent)}</td>
        <td>${esc(j.node || j.pin || '—')}</td>
        <td title="${date(j.createdAt)}">${clock(j.createdAt)}</td>
        <td>${jobAction(j)}${action('job', j.id, '详情')}</td>
      </tr>`).join('')}</tbody></table></div>`;
}

function render() {
  const { jobs, nodes, events } = pool;
  let html;
  switch (page) {
    case 'overview': html = overview(); break;
    case 'nodes': html = nodeCards(nodes.filter(n =>
      statusMatch(nodeStatus(n)) && match(n.id, ...n.agents, ...n.tags))); break;
    case 'jobs': html = jobTable(jobs.filter(j =>
      statusMatch(j.status) && match(j.id, j.agent, j.prompt, j.node, j.pin, j.tag))); break;
    case 'usage': html = reportTable(); break;
    case 'events': {
      const logs = events.filter(e => match(e.kind, e.detail));
      html = logs.length ? '<div class="panel logs">' + logs.map(e =>
        `<div><time>${date(e.at)}</time><strong>${esc(e.kind)}</strong><span>${esc(e.detail)}</span></div>`
      ).join('') + '</div>' : empty('暂无匹配的记录');
    }
  }
  update($('#content'), html);
}

// Keep text selections, focus and scroll position across unchanged poll results.
const views = new WeakMap();
function update(element, html) {
  if (views.get(element) === html && element.hasChildNodes()) return;
  const focused = element.contains(document.activeElement) ? document.activeElement.dataset : null;
  views.set(element, html);
  element.innerHTML = html;
  if (focused) {
    const previous = [...element.querySelectorAll('button')].find(button =>
      button.dataset.action === focused.action && button.dataset.id === focused.id);
    previous?.focus({preventScroll: true});
  }
}

async function showDetail() {
  const target = selected;
  if (!target) return;
  const { type, id } = target;
  let data;
  if (type === 'job') {
    try { data = await request('jobs/' + encodeURIComponent(id)); }
    catch (err) { if (err.message) toast(err.message); return; }
    if (selected !== target) return;
  } else data = pool.nodes.find(item => item.id === id);
  if (!data) return $('#detail').close();
  const rows = fields => '<dl>' + Object.entries(fields)
    .map(([key, value]) => `<dt>${key}</dt><dd>${esc(value)}</dd>`).join('') + '</dl>';
  $('#detailTitle').textContent = type === 'job' ? '任务详情' : '节点详情';
  let html;
  if (type === 'job') {
    const j = data;
    html = pill(j.status) + rows({
      '任务 ID': j.id, '智能体': j.agent, '执行节点': j.node || '待分配',
      '节点要求': j.pin || '自动调度', '标签要求': j.tag || '不限', '优先级': j.priority,
      '执行次数': j.attempts + ' 次（自动尝试上限 ' + j.maxAttempts + '）', '超时限制': j.timeoutSec + ' 秒',
      '失联处理': j.safeToReplay ? '剩余次数内重派' : '待核查', '提交时间': date(j.createdAt), '上次更新': date(j.updatedAt)
    }) + '<h3>任务指令</h3><pre>' + esc(j.prompt) + '</pre><h3>执行结果</h3><pre>' +
      esc(j.output || '暂无结果') + '</pre>' + jobAction(j);
  } else {
    const n = data;
    html = pill(nodeStatus(n)) + rows({
      '节点 ID': n.id, '执行模式': n.mock ? '模拟' : 'OpenClaw',
      '接单状态': n.paused ? '已暂停' : '已启用',
      '智能体': n.agents.join('、'), '标签': n.tags.join('、') || '无',
      '本机并发上限': n.localSlots, '并发': n.active + ' / ' + n.slots, '上次心跳': date(n.lastSeen)
    }) + meter('CPU', n.cpu) + meter('内存', n.memory) +
      '<div class="limits"><span>控制端并发上限</span>' + action('lower',n.id,'降低') + action('raise',n.id,'提高') + action('reset',n.id,'跟随本机') + '</div>' +
      action(n.paused ? 'resume' : 'pause', n.id, n.paused ? '恢复接单' : '暂停接单') +
      ((!pool.demo && n.dynamic && !n.active && (!n.online || n.paused)) ? action('revoke',n.id,'注销设备') : '');
  }
  update($('#detailBody'), html);
  if (!$('#detail').open) $('#detail').showModal();
}

function compose() {
  const { nodes } = pool;
  const agents = list(nodes, 'agents');
  form.reset();
  form.dataset.requestId = crypto.randomUUID();
  form.querySelector('details').open = false;
  $('#formError').textContent = '';
  $('#agentList').innerHTML = agents.map(a => option(a, a)).join('');
  $('#tagList').innerHTML = list(nodes, 'tags').map(a => option(a, a)).join('');
  form.elements.agent.value = agents.includes('main') ? 'main' : (agents[0] || 'main');
  form.elements.pin.innerHTML = option('', '自动调度') +
    nodes.map(n => option(n.id, n.id + ' · ' + nodeStates[nodeStatus(n)])).join('');
  availability();
  $('#composer').showModal();
}

function availability() {
  const { agent, tag, pin } = form.elements;
  const candidates = pool.nodes.filter(n => n.online && !n.paused &&
    n.agents.includes(agent.value) && (!tag.value || n.tags.includes(tag.value)) && (!pin.value || pin.value === n.id));
  $('#availability').textContent = candidates.length ?
    `符合条件的在线节点共 ${candidates.length} 台，空闲后可接单。` : '暂无匹配的在线节点，任务可能长时间排队。';
}

form.addEventListener('input', () => { form.dataset.requestId = crypto.randomUUID(); availability(); });
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (submitting) return;
  const job = Object.fromEntries(new FormData(form));
  job.safeToReplay = form.elements.safeToReplay.checked;
  job.prompt = job.prompt.trim();
  if (!job.prompt) {
    $('#formError').textContent = '请填写任务指令';
    return;
  }
  if (!job.tag) delete job.tag;
  if (!job.pin) delete job.pin;
  for (const key of ['priority', 'timeoutSec', 'maxAttempts']) job[key] = Number(job[key]);
  const button = form.querySelector('[type=submit]');
  submitting = button.disabled = true;
  try {
    await request('jobs', job);
    $('#composer').close();
    toast('任务已提交');
    if (page === 'jobs') {
      $('#search').value = '';
      $('#status').value = '';
    } else if (page !== 'overview') location.hash = 'jobs';
    await refresh();
  } catch (error) {
    $('#formError').textContent = error.message || '提交失败，请核实任务队列。';
  } finally {
    submitting = button.disabled = false;
  }
});

document.addEventListener('click', async event => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const {action: verb, id} = button.dataset;
  if (verb === 'close') return button.closest('dialog').close();
  if (verb === 'job' || verb === 'node') {
    selected = {type: verb, id};
    return showDetail();
  }
  if (submitting) return;
  if (verb==='revoke' && !confirm('注销设备将立即使该节点令牌失效。确认已停止该 Worker，继续注销吗？')) return;
  if (verb === 'retry' && !confirm('前一次执行可能已产生实际影响。请先核查结果，确定要重新执行吗？')) return;
  if (verb === 'cancel' && !confirm('确定取消这条排队中的任务吗？')) return;
  if (['lower','raise','reset'].includes(verb)) {
    const n = pool.nodes.find(x=>x.id===id);
    const limit = verb==='reset' ? null : n.slots + (verb==='lower'?-1:1);
    if (limit!==null && (limit<1 || limit>n.localSlots)) {
      alert('本机允许 1 至 '+n.localSlots+' 个并发任务。');
      return;
    }
    submitting=true;
    try {
      await request('nodes/'+encodeURIComponent(id)+'/capacity',{limit});
      await refresh();
    } catch (e) { if (e.message) alert(e.message); }
    finally { submitting=false; }
    return;
  }
  const path = ['cancel', 'retry'].includes(verb) ? 'jobs' : 'nodes';
  submitting = button.disabled = true;
  try {
    await request(`${path}/${encodeURIComponent(id)}/${verb}`, {});
    $('#detail').close();
    toast({revoke:'已注销设备',retry: '已重新排队', cancel: '已取消任务', pause: '已暂停接单，已有任务继续执行', resume: '已恢复接单'}[verb]);
    await refresh();
  } catch (error) {
    $('#detail').close();
    if (error.message) toast(error.message);
  } finally {
    submitting = button.disabled = false;
  }
});

$('#detail').addEventListener('close', () => { selected = null; });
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
$('#logout').onclick = () => signOut();
$('#reload').onclick = refresh;
$('#create').onclick = compose;
$('#search').oninput = render;
$('#status').onchange = render;
window.addEventListener('hashchange', route);
refresh();
setInterval(() => { if (pool && !syncing && !submitting) refresh(); }, 3000);

const enroll = $('#enroll'), enrollForm = $('#enrollForm');
const uIsPrivate = value=>/^https:\/\/(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(value);
function setNetwork() {
  const {network,endpoint,internal} = enrollForm.elements;
  const local = network.value==='local';
  const wan = network.value==='wan';
  const demoUrl = wan ? 'https://workers.example.com' : 'https://pool.example.com';
  endpoint.placeholder = local ? 'http://127.0.0.1:4310' : demoUrl;
  endpoint.value = local ? (pool.workerUrl?.startsWith('http:')?pool.workerUrl:'http://127.0.0.1:4310') :
    (pool.workerUrl?.startsWith('https:') ? pool.workerUrl : (pool.demo?demoUrl:''));
  internal.checked = network.value==='lan' && (pool.demo || uIsPrivate(endpoint.value));
  internal.closest('label').hidden = local;
  $('#networkHelp').textContent = local ?
    '仅适用于执行机和调度器在同一台 Mac 上。其他 Mac 的 127.0.0.1 指向它自己。' :
    (wan ? '填写实际对外发布的接入域名。管理后台的 SSH 隧道地址仅供管理员使用。' :
      '填写其他 Mac 能访问的调度服务器 HTTPS 地址。使用内部证书时，请先分发并核对根证书。') +
      ' 此处填写服务器地址，执行机和 OpenClaw 网关无需对外开放端口。';
}
enrollForm.elements.network.onchange = setNetwork;
$('#addDevice').onclick = () => {
  enrollForm.reset();
  enrollForm.hidden = false;
  $('#enrollError').textContent = '';
  $('#enrollHint').textContent = pool.demo ? '演示环境仅预览命令。真实设备请在正式控制端注册。' :
    '每个接入码有效期 30 分钟，仅显示一次。重新生成会使同一节点未使用的旧码失效。';
  $('#issue').textContent = pool.demo ? '预览接入步骤' : '生成接入码';
  enrollForm.elements.network.value = pool.workerUrl?.startsWith('http:') ? 'local' : 'lan';
  setNetwork();
  enrollForm.elements.ids.value = pool.demo ? 'mini-04' : '';
  enroll.showModal();
};
enroll.addEventListener('close',()=>$('#invitations').replaceChildren());
enrollForm.onsubmit = async event => {
  event.preventDefault();
  $('#issue').disabled = true;
  try {
    const ids = enrollForm.elements.ids.value.trim().split(/[\s,，]+/);
    if (ids.length > 100 || !ids.every(id=>/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id)))
      throw Error('请填写 1 至 100 个节点 ID，使用字母或数字开头，只含字母、数字、下划线或短横线。');
    const {network,endpoint,agents,slots,tags} = enrollForm.elements;
    const u = new URL(endpoint.value);
    const local = network.value==='local';
    if (local !== ['127.0.0.1','localhost','[::1]'].includes(u.hostname) || (pool.demo && u.port==='4311'))
      throw Error('请选择对应的网络模式。4311 是默认演示端口，请填写正式控制端的地址。');
    if (!pool.demo && (u.hostname.endsWith('.example.com') || u.hostname==='example.com'))
      throw Error('示例域名不能用于注册，请填写实际部署的调度服务器地址。');
    const csv = field => field.value.trim().split(/[，,\s]+/).filter(Boolean);
    const roles=csv(agents), labels=csv(tags);
    if (!roles.length || ![...roles,...labels].every(v=>/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(v)))
      throw Error('请核对智能体 ID 与标签，使用英文逗号分隔多个值。');
    const options = '--agents '+roles.join(',')+' --slots '+Number(slots.value)+(labels.length?' --tags '+labels.join(','):'');
    const ca = enrollForm.elements.internal.checked;
    if (u.username || u.password || u.pathname!=='/' || u.hash || u.search ||
        !(u.protocol==='https:' || (!ca && u.protocol==='http:' && ['localhost','127.0.0.1','[::1]'].includes(u.hostname))))
      throw Error('请检查控制端地址。远程注册只能使用 HTTPS 根地址。');
    const {invitations} = pool.demo ? {invitations:ids.map(id=>({id,code:'演示环境不生成凭据'}))} :
      await request('invitations',{ids});
    if (!enroll.open) return;
    enrollForm.hidden = true;
    $('#invitations').innerHTML = (pool.demo?'<p class="preview">以下仅为命令示例。正式注册请先在调度服务器上启动控制端。</p>':'') + '<p>先在每台 Mac 的项目目录执行注册命令，根据提示单独输入接入码，然后启动 Worker。请通过安全渠道分发对应的接入码。</p>' +
      invitations.map(({id,code,expiresAt})=>`<article><h3>${esc(id)}</h3>
        <p>${expiresAt?'有效期至 '+clock(expiresAt):'演示预览'}</p><pre>${esc(code)}</pre>
        <pre>node ops/enroll.mjs --url '${esc(u.origin)}' --id ${esc(id)} ${esc(options)}${ca?' --ca ops/root.crt':''}</pre>
        <pre>${ca?'NODE_EXTRA_CA_CERTS="$PWD/ops/root.crt" ':''}node --env-file=ops/${esc(id)}.env worker.mjs</pre></article>`).join('');
  } catch (e) { $('#enrollError').textContent=e.message; }
  finally { $('#issue').disabled=false; }
};
