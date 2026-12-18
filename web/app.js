'use strict';

const $ = selector => document.querySelector(selector);
const tokenKey = 'clawpoolToken';
const titles = { overview: '集群概览', nodes: '节点管理', jobs: '任务队列', events: '操作日志' };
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
    $('#mode').textContent = pool.demo ? '演示模式 · 模拟执行' : '管理员';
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
  $('#search').placeholder = { nodes: '搜索节点、智能体或标签', jobs: '搜索最近 200 个任务', events: '搜索最近 200 条日志' }[page] || '';
  $('#status').hidden = page === 'events';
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
  const free = ready.reduce((sum, n) => sum + Math.max(0, n.slots - n.active), 0);
  const count = status => pool.counts?.[status] ?? jobs.filter(j => j.status === status).length;
  const stats = [
    ['server', '在线节点', online.length, ' / ' + nodes.length, list(online, 'agents').length + ' 种智能体在线'],
    ['events', '可用并发', free, ' / ' + slots, count('running') + ' 个任务执行中'],
    ['clock', '排队任务', count('queued'), '', count('review') + ' 个待核查'],
    ['check', '已完成任务', count('succeeded'), '', '累计失败 ' + count('failed') + ' 个任务']
  ];
  return `<section class="stats">${stats.map(([glyph, name, value, suffix, note]) =>
    `<div class="panel stat"><div>${name}<span>${icon(glyph)}</span></div>
      <b>${value}</b><small>${suffix}</small><p>${note}</p></div>`).join('')}</section>
    <section><div class="sectionHead"><h2>节点负载</h2><a href="#nodes">全部节点 ${icon('next')}</a></div>
      ${nodeCards(nodes.slice(0, 6))}</section>
    <section><div class="sectionHead"><h2>最近任务</h2><a href="#jobs">全部任务 ${icon('next')}</a></div>
      ${jobTable(jobs.slice(0, 8))}</section>`;
}

function meter(name, value) {
  const pct = Math.round(Number(value));
  return `<div class="meter">${name}<progress value="${pct}" max="100" aria-label="${name}" class="${pct >= 85 ? 'hot' : ''}"></progress>
    <span>${pct}%</span></div>`;
}

function nodeCards(nodes) {
  if (!nodes.length) return empty(pool.nodes.length ? '没有匹配的节点' : '暂无节点。启动 Worker 后，节点会自动出现在这里。');
  return '<div class="cards">' + nodes.map(n => `
    <article class="panel node">
      <div class="nodeTitle">
        <svg class="device ${nodeStatus(n)}" aria-hidden="true"><use href="#mini"/></svg>
        <div>${action('node', n.id, esc(n.id))}<small>${n.agents.length} 个智能体${n.mock ? ' · 模拟' : ''}</small></div>
        ${pill(nodeStatus(n))}
      </div>
      ${meter('CPU', n.cpu)}${meter('内存', n.memory)}
      <div class="nodeFoot">
        <span>并发 <b>${n.active} / ${n.slots}</b></span>
        ${action(n.paused ? 'resume' : 'pause', n.id, n.paused ? '恢复接单' : '暂停接单')}
      </div>
    </article>`).join('') + '</div>';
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
      '提交时间': date(j.createdAt), '上次更新': date(j.updatedAt)
    }) + '<h3>任务指令</h3><pre>' + esc(j.prompt) + '</pre><h3>执行结果</h3><pre>' +
      esc(j.output || '暂无结果') + '</pre>' + jobAction(j);
  } else {
    const n = data;
    html = pill(nodeStatus(n)) + rows({
      '节点 ID': n.id, '执行模式': n.mock ? '模拟' : 'OpenClaw',
      '接单状态': n.paused ? '已暂停' : '已启用',
      '智能体': n.agents.join('、'), '标签': n.tags.join('、') || '无',
      '并发': n.active + ' / ' + n.slots, '上次心跳': date(n.lastSeen)
    }) + meter('CPU', n.cpu) + meter('内存', n.memory) +
      action(n.paused ? 'resume' : 'pause', n.id, n.paused ? '恢复接单' : '暂停接单');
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
  if (verb === 'retry' && !confirm('前一次执行可能已产生实际影响。请先核查结果，确定要重新执行吗？')) return;
  if (verb === 'cancel' && !confirm('确定取消这条排队中的任务吗？')) return;
  const path = ['cancel', 'retry'].includes(verb) ? 'jobs' : 'nodes';
  submitting = button.disabled = true;
  try {
    await request(`${path}/${encodeURIComponent(id)}/${verb}`, {});
    $('#detail').close();
    toast({retry: '已重新排队', cancel: '已取消任务', pause: '已暂停接单，已有任务继续执行', resume: '已恢复接单'}[verb]);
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
