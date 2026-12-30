'use strict';

const $ = id => document.getElementById(id);
const sessionKey = 'clawpool.worker.panel';
const protocol = 'clawpool-worker-v1';
const registrationFormat = 'clawpool-worker-v2';
const registrationFields = ['format','id','url','internal'];
const validId = id => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id) &&
  !['constructor','prototype'].includes(id.toLowerCase());
const fields = ['format','id','url','agents','tags','slots','internal'];
const stateNames = {
  ready:'已自启 · 运行中', disabled:'已停用', stopped:'未运行', missing:'未安装', unknown:'无法确认',
  mismatch:'需核对启动项', running:'运行中', installed:'已安装 · 未运行'
};
const actions = {
  allowUpdates:['允许远程升级','允许本调度端管理员在空闲时安装通过项目发布签名验证的新版 Worker 并重启服务。仅对本节点生效，不改变 OpenClaw 授权。'],
  denyUpdates:['关闭远程升级','请先核对没有升级正在进行。将停止接收新升级，升级授权委托随之失效。当前版本和已授予的权限保持不变。'],
  allowUpgradeAccess:['开启委托','后续管理员在签名升级时勾选最高管理权限，安装核验成功后将自动开启下列权限，无需再次在本机确认。已收到的申请仍需单独处理。'],
  denyUpgradeAccess:['撤销委托','后续升级中的权限申请需在本机确认。远程升级仍可用，已经授予的权限继续生效，可在各模块逐项关闭。'],
  install:['安装登录自启','将为当前 macOS 用户安装并启动 Worker。请先退出前台 Worker，避免重复运行。'],
  repair:['修复并重载','将重新启用并加载此节点的登录服务，读取已保存的配置。请先在调度端暂停接单，等待运行中的任务和结果补传完成。'],
  uninstall:['停用自启','将停止后台 Worker 并移除登录启动项，保留本机配置和登记。请先在调度端暂停接单，等待任务和结果补传完成。'],
  gateway:['安装 Gateway 自启','将调用 OpenClaw 官方命令，为当前用户安装 Gateway 登录服务。已有配置不会被覆盖。']
};
let token, status, baseline, preflight, timer, pendingService, noticeRevision, sourceFormat;
let busy = false, closed = false, conflict = false, pem = '', importedFingerprint = '';
const selected = new Set(), agents = new Map(), extras = new Set(), labelChoices = new Set();

// The access credential arrives in the URL fragment. Keep navigation entirely
// in-page so neither browser history nor reload can mistake a tab for a token.
const tabs=[...$('panelTabs').querySelectorAll('[role=tab]')];
function selectPanel(active){
  for(const tab of tabs){
    const selected=tab===active;
    tab.setAttribute('aria-selected',String(selected));
    tab.tabIndex=selected?0:-1;
    $(tab.getAttribute('aria-controls')).hidden=!selected;
  }
}
function showPanels(same){
  const registered=!!status.config;
  $('panelTabs').hidden=!registered;
  $('filesTab').hidden=$('fileShareCard').hidden&&$('locationCard').hidden;
  const home=$('configPanel');
  if(registered){
    home.setAttribute('role','tabpanel');
    home.setAttribute('aria-labelledby','configTab');
  }else{
    home.removeAttribute('role');
    home.removeAttribute('aria-labelledby');
  }
  const active=tabs.find(tab=>!tab.hidden&&tab.getAttribute('aria-selected')==='true');
  selectPanel(same&&registered&&active?active:$('configTab'));
  if(!same)$('shareExtras').open=false;
}
function activate(next){
  if(next.getAttribute('aria-selected')==='true')return;
  selectPanel(next);
  if($('error').hidden)set('notice','');
  if($('workspace').getBoundingClientRect().top<0)$('workspace').scrollIntoView({block:'start'});
}
for(const tab of tabs){
  tab.onclick=()=>activate(tab);
  tab.onkeydown=event=>{
    const list=tabs.filter(item=>!item.hidden),index=list.indexOf(tab);
    const next={Home:0,End:list.length-1,ArrowLeft:(index+list.length-1)%list.length,ArrowRight:(index+1)%list.length}[event.key];
    if(!Number.isInteger(next))return;
    event.preventDefault();
    activate(list[next]);
    list[next].focus();
  };
}
// Switching tabs preserves drafts. A full reload after a write also repaints
// other tabs, so ask before discarding an unrelated permission change.
function discardable(except){
  if(!status?.config)return true;
  const edited=[];
  if(except!=='share'&&!$('fileShareCard').hidden){
    const {mode,volumeMode='off',access='off',folders=[]}=status.share;
    const rows=Array.from($('diskGrants').children,row=>row.grant());
    const scopeChanged=Array.from($('workspaceShares').querySelectorAll('input')).some(c=>c.checked!==c.defaultChecked);
    if(mode!==$('fileShareMode').value||volumeMode!==$('volumeMode').value||access!==$('workspaceShareMode').value||
      scopeChanged||rows.length!==folders.length||rows.some(({id,label,mode},i)=>
        id!==folders[i].id||label!==folders[i].label||mode!==folders[i].mode))edited.push('设备文件共享');
  }
  if(except!=='remote'&&!$('localRemoteCard').hidden&&
    Array.from($('localRemoteOptions').querySelectorAll('input')).some(c=>c.checked!==c.defaultChecked))edited.push('远程管理授权');
  if(!$('locationCard').hidden&&!$('addressOptions').hidden&&!$('saveAddress').disabled)edited.push('参考地址更新');
  return !edited.length||window.confirm('继续将放弃「'+edited.join('、')+'」中未保存的修改。确定继续吗？');
}
function configWarning(message){
  selectPanel($('configTab'));
  feedback(message,true);
}
function set(id, text) {
  $(id).textContent = text || '';
  $(id).hidden = !text;
}
function badge(id, label, kind='') {
  set(id,label);
  $(id).dataset.kind = kind;
}
function feedback(text, failed=false, pending=false) {
  set('error',failed ? text : '');
  set('notice',failed ? '' : text);
  if(failed && /EHOSTUNREACH|本地网络/.test(text)){
    selectPanel($('configTab'));
    $('privacyGuide').open=true;
  }
  $('notice').toggleAttribute('data-pending',pending);
  if(text && !pending) {
    const el = $(failed?'error':'notice');
    if(el.getBoundingClientRect().top < 0) el.scrollIntoView({block:'center'});
  }
}
function rows(id, values) {
  const parts = [];
  for(const [key,value] of values) {
    const dt = document.createElement('dt'), dd = document.createElement('dd');
    dt.textContent = key;
    dd.textContent = value ?? '未检测到';
    parts.push(dt,dd);
  }
  $(id).replaceChildren(...parts);
}
function finish(message) {
  closed = true;
  token = null;
  clearInterval(timer);
  preflight = null;
  $('code').value = '';
  $('json').value = '';
  try { sessionStorage.removeItem(sessionKey); } catch {}
  $('workspace').hidden = $('refresh').hidden = $('close').hidden = true;
  set('stamp','要再次打开，请双击「执行机控制台.command」。');
  feedback(message);
}
async function api(action, body={}) {
  let response;
  try {
    response = await fetch('/api/'+action,{
      method:'POST',cache:'no-store',redirect:'error',credentials:'omit',referrerPolicy:'same-origin',
      headers:{'Content-Type':'application/json', Authorization:'Bearer '+token},
      body:JSON.stringify(body),signal:AbortSignal.timeout(170000)
    });
  } catch {
    throw Error('未收到本机服务的响应。请重新检测以确认上次操作结果。若面板已退出，请双击「执行机控制台.command」重新打开。');
  }
  const data = await response.json().catch(()=>null);
  if(!response.ok) throw Error(data?.error || '本机服务拒绝了请求，请重新打开面板。');
  if(!data && action!=='close') throw Error('本机返回了无法识别的结果，请重新检测。');
  return data;
}
async function run(progress, work) {
  if(busy || closed) return;
  busy = $('workspace').inert = $('refresh').disabled = $('close').disabled = true;
  $('workspace').setAttribute('aria-busy','true');
  feedback(progress,false,true);
  try {
    const message = await work();
    if(!closed) feedback(message);
  } catch(e) {
    if(!closed) feedback(e.message || '操作失败，请检查本机服务。',true);
  } finally {
    $('workspace').removeAttribute('aria-busy');
    busy = $('workspace').inert = $('refresh').disabled = $('close').disabled = false;
  }
}
function readSession() {
  const fragment = location.hash.slice(1);
  if(location.hash) history.replaceState(null,'',location.pathname);
  if(fragment) {
    if(!/^[a-f0-9]{64}$/i.test(fragment)) return;
    try { sessionStorage.setItem(sessionKey,fragment); } catch {}
    return fragment;
  }
  try { return sessionStorage.getItem(sessionKey); } catch { return null; }
}

function showHealth(data) {
  const h = data.system, cli = data.openclaw;
  set('version',data.version ? 'v'+data.version : '');
  set('deviceName',h.hostname || '本机');
  set('chip',[h.chip,h.cores && h.cores+' 核',h.arch].filter(Boolean).join(' · '));
  rows('resources',[
    ['物理内存',gibText(h.ramGB)],
    ['可用磁盘',gibText(h.diskFreeGB)],
    ['轻量任务建议',h.suggestedSlots ? '从 '+h.suggestedSlots+' 并发起测' : null]
  ]);
  const risk = data.startupRisk || '';
  $('startupRisk').hidden = !risk;
  set('startupRiskText',risk);
  $('check').disabled = $('install').disabled = !!risk;
  const ready = data.localReady && !risk;
  badge('localReady',ready?'检测通过':'需检查',ready?'ok':'warn');
  rows('detection',[
    ['OpenClaw',cli.version || null],
    ['Gateway 检查',cli.gateway?'通过':'未通过'],
    ['本机智能体',cli.agents.length+' 个']
  ]);
  const warnings = (cli.issues || []).map(issue=>{
    const el = document.createElement('li');
    el.textContent = issue;
    return el;
  });
  $('issues').replaceChildren(...warnings);
  $('issues').hidden = !warnings.length;
  for(const service of ['worker','gateway','remote']) {
    const state = data.startup[service];
    const kind = ['ready','running'].includes(state) ? 'ok' : ['mismatch','disabled','stopped'].includes(state) ? 'warn' : '';
    badge(service+'State',stateNames[state] || '无法确认',kind);
  }
  const registered = !!data.config;
  $('serviceActions').hidden = !registered;
  paintLocation(data);
  showDelegation(data);
  showUpgradeAccess(data.config,data.delegation?.grants.upgrades,data);
  showPolicy(data);
  showAccessRequest(data);
  const opt=data.remoteUpdate;
  $('workerPermission').hidden=!registered||!opt;
  $('allowUpdates').hidden=!opt?.available||opt.enabled||!data.config?.outbox;
  $('denyUpdates').hidden=!opt?.enabled;
  set('workerPermissionHint',opt?.reason||(opt?.enabled?'已授权。请保持登录自启和加密结果补传开启。':
    !data.config?.outbox?'请先开启结果补传。':'未授权。允许后可由调度端升级本机 Worker，需要登录自启。'));
  const delegated=data.upgradeAccess;
  $('upgradeAccess').hidden=!opt?.available;
  $('upgradeAccessActions').hidden=!delegated||!delegated.enabled&&!data.config.outbox;
  $('allowUpgradeAccess').hidden=!delegated||delegated.enabled;
  $('denyUpgradeAccess').hidden=!delegated?.enabled;
  const prerequisite=!data.config?.managed?'请先通过「配置执行机.command」开启受限管理。':
    !opt?.enabled?'允许远程升级后，可单独委托调度端在升级时开启管理权限。':
    !data.config.outbox?'加密结果补传已关闭，恢复后才能使用升级授权委托。':'';
  badge('upgradeAccessState',delegated?.enabled?'已委托':delegated||prerequisite?'未开启':'待核对',
    delegated?.enabled?'ok':delegated||prerequisite?'':'warn');
  set('upgradeAccessHint',prerequisite||(!delegated?'请核对执行机控制台版本和委托文件权限。':
    delegated.enabled?'管理员推送升级时勾选最高管理权限，核验通过后自动开启。撤销委托会保留已生效的权限。':
      '默认关闭。委托后，管理员可在后续签名升级时勾选最高管理权限，无需本机再次确认。'));
  $('install').hidden = data.startup.worker!=='missing';
  $('repair').hidden = $('uninstall').hidden = !['ready','stopped','disabled','mismatch'].includes(data.startup.worker);
  $('gateway').hidden = data.startup.gateway!=='missing';
  set('serviceHint',risk?'当前目录不适合安装登录服务，请先按「检查安装目录」的提示处理。':
    !registered?'选定已登记节点后，可在这里管理登录服务。':
    data.startup.worker==='ready'?'登录后自动运行。接单设置保存后请核对新心跳。':
    data.startup.worker==='missing'?'此账号未安装 Worker 登录项。安装前请退出前台实例。':
    '请核对节点 ID 与原安装路径，避免替换其他实例。');
  set('stamp','本机检测于 '+new Date().toLocaleTimeString('zh-CN',{hour12:false}));
}

function indexAgents(cli) {
  agents.clear();
  for(const id of cli.agents) if(validId(id)) agents.set(id,{id});
  for(const a of cli.inventory || []) {
    if(agents.has(a.id)) agents.set(a.id,a);
  }
}
function describeAgent(id) {
  const name=agents.get(id)?.name;
  return name && name!==id ? name+'（'+id+'）' : id;
}
function showScope() {
  const follow=$('followAgents').checked;
  const all=follow && agents.size>0 && agents.size<=256;
  $('registrationHint').hidden=sourceFormat!==registrationFormat;
  $('followHint').toggleAttribute('data-enabled',follow);
  set('agentTitle',follow?'手动接单名单 · 回退使用':'手动接单名单');
  set('agentHint',all?'当前跟随本机 '+agents.size+' 个智能体。关闭跟随后恢复手动名单。':
    follow?'当前清单为空或超过 256 个，按手动名单接单。':'仅允许勾选的智能体接单。调度端仍可进一步限制范围。');
  $('managedHint').hidden=!status.config?.managed;
}
function ceiling(){
  return $('slotCeiling').value===''?null:Number($('slotCeiling').value);
}
function showSlots(){
  const slots=Number($('slots').value), max=ceiling();
  const valid=Number.isInteger(slots)&&slots>=1&&slots<=64;
  $('slotCeiling').min=String(valid?slots:1);
  $('slotCeiling').placeholder=valid?'跟随默认值 '+slots:'跟随本机默认值';
  const invalid=!valid || max!==null && (!Number.isInteger(max)||max<slots||max>64);
  $('slotHint').toggleAttribute('data-invalid',invalid);
  set('slotHint',!valid?'本机默认并发应为 1 到 64 的整数。':invalid?'控制端可调上限应为 '+slots+' 至 64 的整数。':
    '整机共享并发。控制端最多可设为 '+(max??slots)+'，未设置时默认 '+slots+'。分组和集群策略仍生效。');
}
$('slots').oninput=$('slotCeiling').oninput=showSlots;
$('followAgents').onchange=showScope;

function pendingScope(){
  const {config,dispatchNotice:request}=status;
  if(!config||!request)return null;
  const following=config.followAgents && agents.size>0 && agents.size<=256;
  const additions=request.agents.filter(id=>agents.has(id)&&!following&&!config.agents.includes(id));
  const slots=request.slots>(config.slotCeiling??config.slots)?request.slots:null;
  return additions.length||slots?{additions,slots,seenAt:request.seenAt,revision:request.revision}:null;
}
function showRequest(){
  const scope=pendingScope();
  $('dispatchNotice').hidden=!scope;
  if(!scope)return;
  const items=[];
  if(scope.additions.length)items.push(['新增智能体',scope.additions.map(describeAgent).join('、')]);
  if(scope.slots)items.push(['可调上限',(status.config.slotCeiling??status.config.slots)+' → '+scope.slots]);
  rows('noticeScope',items);
  set('noticeTime',new Date(scope.seenAt).toLocaleTimeString('zh-CN',{hour12:false})+' 收到');
  set('noticeHint',noticeRevision===scope.revision?'已填入，请核对下方设置后保存。':
    '填入只会增补名单或提高上限。请核对后保存，不会自动开启跟随。');
  $('applyDispatch').disabled=conflict;
}
$('applyDispatch').onclick=()=>{
  const scope=pendingScope();
  if(!scope||conflict)return;
  const next=new Set([...selected,...scope.additions]);
  if(next.size>256)return feedback('增补后手动名单超过 256 个，请手动调整。',true);
  for(const id of scope.additions)selected.add(id);
  if(scope.slots && scope.slots>Math.max(ceiling()??0,Number($('slots').value)))$('slotCeiling').value=scope.slots;
  $('agentSearch').value='';
  noticeRevision=scope.revision;
  drawAgents();
  showSlots();
  showRequest();
  feedback('建议已填入，尚未保存。请核对智能体和并发设置。');
};
function updateCount() {
  set('agentCount','已选 '+selected.size+' · 本机 '+agents.size);
  const unavailable = [...selected].filter(id=>!agents.has(id));
  set('missing',unavailable.length?'本机未发现 '+unavailable.slice(0,6).join('、')+
    (unavailable.length>6?' 等 '+unavailable.length+' 项':'')+'。请核对 ID 和 OpenClaw 清单，未识别的智能体无法通过预检。':'');
}
function drawAgents() {
  const localOnly=sourceFormat===registrationFormat;
  $('agentSearch').placeholder=localOnly?'搜索本机名称、ID 或模型':'搜名称、ID、模型或填新 ID';
  const query = $('agentSearch').value.trim(), term = query.toLowerCase();
  const ids = new Set([...selected,...agents.keys(),...extras]);
  const nodes = [];
  for(const id of ids) {
    const item = agents.get(id);
    const name = item?.name?.trim();
    if(term && !id.toLowerCase().includes(term) && !name?.toLowerCase().includes(term) && !item?.model?.toLowerCase().includes(term)) continue;
    const label = document.createElement('label'), box = document.createElement('input'), title = document.createElement('span');
    label.className = 'agent';
    box.type = 'checkbox';
    box.value = id;
    box.checked = selected.has(id);
    box.autocomplete = 'off';
    title.textContent = name || id;
    if(name && name!==id) {
      const small = document.createElement('small');
      small.textContent = id;
      title.append(small);
    }
    if(item?.model) {
      const model = document.createElement('small');
      model.textContent = item.model;
      title.append(model);
    }
    label.append(box,title);
    if(!item||item.isDefault) {
      const hint = document.createElement('span');
      hint.className = 'badge';
      hint.textContent = item?'默认':'未发现';
      hint.dataset.kind = item?'info':'warn';
      label.append(hint);
    }
    nodes.push(label);
  }
  if(!nodes.length) {
    const empty = document.createElement('p');
    empty.textContent = localOnly ? '未找到匹配的本机智能体，请检查 OpenClaw 或重新检测。' :
      term?'没有匹配项。可输入完整智能体 ID。':'未发现本机智能体，请检查 OpenClaw 或输入 ID。';
    nodes.push(empty);
  }
  $('agents').replaceChildren(...nodes);
  $('addAgent').hidden = localOnly || !validId(query) || ids.has(query);
  updateCount();
}
$('agentSearch').oninput = drawAgents;
$('agents').onchange = event=>{
  const box = event.target;
  if(box.type!=='checkbox') return;
  if(box.checked && selected.size>=256) {
    box.checked = false;
    feedback('每台执行机最多可授权 256 个智能体。',true);
    return;
  }
  if(box.checked) selected.add(box.value);
  else selected.delete(box.value);
  updateCount();
};
$('addAgent').onclick = ()=>{
  const id = $('agentSearch').value.trim();
  if(!validId(id)||agents.has(id)) return;
  if(selected.size>=256) return feedback('最多可选择 256 个智能体。',true);
  extras.add(id);
  selected.add(id);
  $('agentSearch').value = '';
  drawAgents();
};
function tags() {
  const text = $('tags').value.trim();
  return text ? text.split(/[,，\s]+/).filter(Boolean) : [];
}
function drawTags() {
  const known = new Set([...(status.knownTags||[]),...(status.config?.tags||[]),...(status.preset?.tags||[]),...labelChoices]);
  const list = [...known].filter(validId);
  const current = tags();
  $('tagOptions').replaceChildren(...list.map(tag=>{
    const b = document.createElement('button');
    b.type='button';
    b.dataset.tag=tag;
    b.textContent=tag;
    b.setAttribute('aria-pressed',String(current.includes(tag)));
    return b;
  }));
  $('tagOptions').hidden = !list.length;
}
$('tagOptions').onclick = event=>{
  const tag = event.target.dataset.tag;
  if(!tag) return;
  const current = tags();
  $('tags').value = (current.includes(tag)?current.filter(x=>x!==tag):[...current,tag]).join(', ');
  $('tags').oninput();
};
$('tags').oninput = ()=>{
  const values = new Set(tags());
  for(const b of $('tagOptions').children) b.setAttribute('aria-pressed',String(values.has(b.dataset.tag)));
};

function draft() {
  return {format:sourceFormat,id:$('nodeId').value.trim(),url:$('url').value.trim(),
    agents:[...selected],tags:tags(),slots:Number($('slots').value),internal:$('internal').checked,
    slotCeiling:ceiling(),followAgents:$('followAgents').checked};
}
function validateEndpoint(c) {
  if(!validId(c.id)||c.id.toLowerCase()==='server') throw Error('请填写有效的节点 ID。');
  let url;
  try { url = new URL(c.url); } catch { throw Error('请输入完整的调度端 Worker 入口。'); }
  const parts=typeof c.url==='string'&&c.url.match(/^https?:\/\/(\[[a-f0-9:.]+\]|[a-z0-9][a-z0-9._-]*)(?::([0-9]{1,5}))?\/?$/i);
  if(!parts||c.url.length>2048||Number(parts[2])===0||(!parts[1].startsWith('[')&&parts[1].toLowerCase()!==url.hostname)||
    !(url.protocol==='https:'||(!c.internal&&['localhost','127.0.0.1','[::1]'].includes(url.hostname)))||
    typeof c.internal!=='boolean') throw Error('请填写 HTTPS 根地址，不含路径、账号或参数。同机回环才可使用 HTTP。');
}
function validate(c) {
  validateEndpoint(c);
  const list = items=>Array.isArray(items)&&items.length<=256&&items.every(validId)&&new Set(items).size===items.length;
  if(!list(c.agents)||!c.agents.length) throw Error('请至少选择一个智能体，不能重复，最多 256 个。');
  if(!list(c.tags)) throw Error('请检查标签。支持 1 到 64 位字母、数字、下划线或短横线，不能重复，最多 256 项。');
  if(!Number.isInteger(c.slots)||c.slots<1||c.slots>64) throw Error('本机默认并发需为 1 到 64 的整数。');
  if(c.slotCeiling!=null && (!Number.isInteger(c.slotCeiling)||c.slotCeiling<c.slots||c.slotCeiling>64))
    throw Error('控制端可调上限应为 '+c.slots+' 至 64 的整数，留空则跟随默认并发。');
}
function changed() {
  if(!baseline) return false;
  const c = draft();
  return c.followAgents!==(baseline.followAgents??false)||c.slotCeiling!==(baseline.slotCeiling??null)||
    !!pem||!!$('json').value.trim()||fields.some(k=>JSON.stringify(c[k])!==JSON.stringify(baseline[k]));
}
function showCA() {
  const internal = $('internal').checked;
  const fingerprint = importedFingerprint || status.caFingerprint;
  $('caImport').hidden = !internal;
  $('caDetails').hidden = !internal||!fingerprint;
  set('fingerprint',internal?fingerprint:'');
  set('caHint',pem?'已读取指定的公有根证书，请与管理员核对下方指纹。':
    fingerprint?'已检测到本机 ops/root.crt，请核对指纹。':'请选择 PEM 格式的公有根证书，请勿导入私钥。');
  if(internal&&!status.config) $('caDetails').open = true;
}
function localDefaults(endpoint) {
  const suggested=status.openclaw.suggestedAgent;
  return {...endpoint,agents:agents.has(suggested)?[suggested]:[],tags:[],
    slots:status.system.suggestedSlots || 1,followAgents:false,slotCeiling:null};
}
function fill(c) {
  for(const k of ['id','url','agents','tags','slots','internal']) {
    if(c[k]===undefined) throw Error('配置缺少必要字段。');
  }
  sourceFormat = c.format;
  $('nodeId').value = c.id;
  $('url').value = c.url;
  $('internal').checked = c.internal;
  $('slots').value = c.slots;
  $('slotCeiling').value = c.slotCeiling??'';
  $('followAgents').checked = c.followAgents===true;
  noticeRevision=undefined;
  showScope();
  showSlots();
  showRequest();
  $('tags').value = c.tags.join(', ');
  labelChoices.clear();
  for(const tag of c.tags) labelChoices.add(tag);
  $('agentSearch').value = $('json').value = '';
  selected.clear();
  extras.clear();
  for(const id of c.agents) {
    selected.add(id);
    if(!agents.has(id)) extras.add(id);
  }
  drawAgents();
  drawTags();
  showCA();
}
function editMode() {
  clearInterval(timer);
  preflight = null;
  $('code').value = '';
  $('review').hidden = true;
  const registered = !!status.config;
  const waiting = !registered && status.profiles.length>0;
  $('edit').hidden = waiting;
  $('pick').hidden = !waiting;
  $('nodeId').readOnly = $('url').readOnly = registered;
  $('caRow').hidden = $('importRow').hidden = $('check').hidden = registered;
  $('save').hidden = $('reset').hidden = $('probe').hidden = !registered;
  $('profileRow').hidden = !status.profiles.length;
  $('profile').disabled = status.profiles.length===1 && registered;
  $('save').disabled = conflict;
  set('configTitle',registered?'本机配置':'接入配置');
  badge('stage',registered?'已登记':waiting?'请选择节点':'1 / 2 · 填写配置',registered?'ok':'info');
  set('scopeNote',registered?'RC62 起，正在运行的 Worker 会重新读取接单设置。保存后请在调度端核对新心跳。旧版请排空任务后升级并重载。':
    '请确认本机允许的接单范围。预检会检查本机和调度端，可能临时启动登录项验证后台连接，不会使用接入码。');
  set('authInfo',registered?[status.config.internal?'内部 CA':status.config.url.startsWith('https:')?'系统证书':'同机回环',
    status.config.managed?'已开启受限管理':'只读探测',status.config.outbox?'开启结果补传':'仅内存交付'].join(' · '):'');
}
function paintLocation(data){
  const network=data.network;
  $('locationCard').hidden=!data.config||!network;
  if(!data.config||!network)return;
  const fix=network.fix,ip=network.addresses?.[0];
  const lan=/^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(ip);
  const type=lan?'局域网 IPv4':ip?.includes(':')?'IPv6':'IPv4';
  badge('locationBadge',network.issue?'文件异常':network.enabled?'自动定位开启':'已关闭',network.enabled?'ok':'warn');
  rows('locationInfo',[
    ['设备 IP',ip?ip+'（'+type+'）':network.addresses===null?'不上报':'未检测到'],
    ['系统定位',fix?fix.lat+' / '+fix.lon:network.enabled?'等待 Worker 上报':'已关闭'],
    ...(fix?.address?[['参考地址',fix.address]]:[]),
    ...(fix?.addressUpdated?[['地址查询时间',new Date(fix.addressUpdated).toLocaleString('zh-CN')]]:[]),
    ...(network.enabled?[['地址更新',network.addressHours?'每 '+network.addressHours+' 小时':'仅手动']]:[]),
    ...(fix?[['定位时间',new Date(fix.at).toLocaleString('zh-CN')]]:[])
  ]);
  $('clearFix').hidden=!network.enabled&&!network.issue;
  $('shareFix').hidden=!!network.enabled;
  $('addressOptions').hidden=!network.enabled||!!network.issue;
  $('addressHours').value=String(network.addressHours||0);
  $('saveAddress').disabled=true;
}
async function toggleLocation(enabled,addressHours=0){
  const {id,revision}=status.config;
  const result=await api('location',{id,revision,enabled,addressHours,locationRevision:status.network.locationRevision});
  Object.assign(status.network,result,{issue:false});
  paintLocation(status);
  return enabled?'已开启，Worker 将在下次成功心跳时请求系统定位。':'已关闭并清除，本机下一次成功心跳后调度端生效。';
}
$('addressHours').onchange=()=>{
  $('saveAddress').disabled=Number($('addressHours').value)===(status.network.addressHours||0);
};
$('saveAddress').onclick=()=>{
  const hours=Number($('addressHours').value);
  if(hours&&!confirm('允许本机按计划向 Apple 地图发送三位小数的经纬度，查询参考地址并与调度端管理员共享？'))return;
  return run('正在保存参考地址更新设置…',async()=>{
    await toggleLocation(true,hours);
    return (hours?'已开启参考地址自动更新。':'已关闭自动更新，仍允许管理员手动查询。')+'下次成功心跳后将重新定位。';
  });
};
$('shareFix').onclick=()=>run('正在开启定位…',()=>toggleLocation(true));
$('clearFix').onclick=()=>run('正在关闭定位…',()=>toggleLocation(false));
function render(data, preserve=false) {
  const same = status && data.config?.id===status.config?.id && (!!data.config||!data.profiles.length);
  const keep = preserve && same && (changed()||!data.config);
  conflict = !!(keep && data.config && (conflict || status.config.revision!==data.config.revision));
  status = data;
  set('presetIssue',data.presetIssue);
  showHealth(data);
  indexAgents(data.openclaw);
  const options = data.profiles.map(id=>new Option(id,id));
  if(!data.config) options.unshift(new Option('选择本机已登记的节点',''));
  $('profile').replaceChildren(...options);
  $('profile').value = data.config?.id || '';
  $('probeResult').hidden = true;
  set('probeMessage','');
  $('probeFacts').replaceChildren();
  editMode();
  if(keep) {
    if(noticeRevision && noticeRevision!==data.dispatchNotice?.revision){
      conflict=true;
      $('save').disabled=true;
    }
    showScope();
    showSlots();
    showRequest();
    drawAgents();
    drawTags();
    showCA();
  } else if(data.config||!data.profiles.length) {
    pem = importedFingerprint = '';
    const endpoint=data.preset || {format:registrationFormat,id:'',url:'',internal:false};
    baseline = data.config || (endpoint.format===registrationFormat ? localDefaults(endpoint) : endpoint);
    fill(baseline);
  } else {
    baseline = null;
  }
  showPanels(same);
  if(conflict)selectPanel($('configTab'));
  $('workspace').hidden = false;
}
async function load(id, keep=false) {
  const data = await api('status',id ? {id} : {});
  render(data,keep);
  if(conflict) throw Error('本机配置或调度端建议已变化。已保留当前选择，请先记录修改，再点「还原修改」加载最新配置。');
}
async function afterWrite(id,message) {
  try { await load(id); }
  catch(e) {
    $('workspace').hidden = true;
    throw Error(message+' 重新检测失败。'+e.message+' 请勿重复提交。');
  }
  return message;
}
$('refresh').onclick = ()=>discardable()&&run('正在检测本机 OpenClaw 和登录服务…',async()=>{
  const checked = !!preflight;
  await load(status?.config?.id,true);
  return checked?'检测结果已更新，请重新检查接入条件。':'本机检测已更新。';
});
$('profile').onchange = ()=>{
  const id = $('profile').value;
  $('profile').value = status.config?.id || '';
  if(!id||id===status.config?.id||changed()&&!window.confirm('切换节点将放弃尚未保存的修改。继续吗？')) return;
  if(discardable())run('正在读取节点配置…',()=>load(id));
};
$('reset').onclick = ()=>{
  if(!discardable())return;
  render(status);
  feedback('已还原为本机已保存的配置。');
};
function importConfig(text) {
  if(text.length>49152 || /[\r\n]/.test(text))
    throw Error('请使用管理员提供的完整单行 JSON 配置，不含接入码或额外字段。');
  let c;
  try { c=JSON.parse(text); } catch { throw Error('无法解析 JSON，请重新复制完整的接入配置。'); }
  const keys=c?.format===registrationFormat?registrationFields:c?.format===protocol?fields:null;
  const count=text.match(/"(?:[^"\\]|\\.)*"[ \t]*:/g)?.length;
  if(!keys||count!==keys.length||Object.keys(c).length!==keys.length||!keys.every(k=>Object.hasOwn(c,k)))
    throw Error('请使用 ClawPool 执行机配置，不能包含接入码、额外字段或重复字段。');
  if(c.format===registrationFormat) {
    validateEndpoint(c);
    const previous=draft();
    // Keep local choices on a repeated import, never carry over a v1 invite's
    // permissions, or an explicit grant intended for a different endpoint.
    const keep=previous.format===registrationFormat&&(!previous.id||previous.id===c.id)&&
      (!previous.url||previous.url===c.url)&&(!previous.url||previous.internal===c.internal);
    if(!keep||!c.internal) pem = importedFingerprint = '';
    fill(keep?{...previous,...c,agents:previous.agents.filter(id=>agents.has(id))}:localDefaults(c));
    set('presetIssue','');
    return '已填入 '+c.id+' 的接入地址。请核对下方本机智能体、并发和证书。';
  }
  validate(c);
  pem = importedFingerprint = '';
  fill(c);
  set('presetIssue','');
  return '已填入 '+c.id+' 的接入配置。请核对地址和接单范围。';
}
$('applyJson').onclick = ()=>run('正在检查配置…',()=>{
  const text=$('json').value.trim();
  $('json').value='';
  return importConfig(text);
});
function fileAction(field,button,consume) {
  $(button).onclick = ()=>$(field).click();
  $(field).onchange = ()=>{
    const file = $(field).files[0];
    $(field).value = '';
    if(!file) return;
    run('正在读取文件…',async()=>{
      if(!file.size||file.size>65536) throw Error('请选择大小不超过 64 KiB 的非空文件。');
      return consume((await file.text()).trim());
    });
  };
}
fileAction('configFile','importFile',importConfig);
fileAction('caFile','importCa',async text=>{
  if(!/^-----BEGIN CERTIFICATE-----\s+[A-Za-z0-9+/=\s]+\s+-----END CERTIFICATE-----$/.test(text))
    throw Error('请仅选择一份 PEM 格式的公有根证书，不含私钥。');
  let bytes;
  try { bytes = Uint8Array.from(atob(text.split('-----')[2].replace(/\s/g,'')),c=>c.charCodeAt(0)); }
  catch { throw Error('无法解码该证书，请向管理员核对。'); }
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  importedFingerprint = [...digest].map(n=>n.toString(16).padStart(2,'0')).join(':').toUpperCase();
  pem = text+'\n';
  showCA();
  return '请与管理员提供的 SHA-256 指纹逐字核对。';
});
$('internal').onchange = ()=>{
  if(!$('internal').checked) pem=importedFingerprint='';
  showCA();
};

function connectionFacts(result,url) {
  const facts = [['连接预检',result.background===true?'临时登录项握手通过':'前台握手通过，未验证登录项']];
  if(url.startsWith('https:')) {
    const end = Date.parse(result.certificateExpiresAt);
    const expiry = Number.isFinite(end) ? new Date(end).toLocaleString('zh-CN',{
      year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false,timeZoneName:'short'
    }) : '未取得';
    facts.push(['服务端证书到期',expiry]);
  }
  if(result.fingerprint) facts.push(['CA 指纹',result.fingerprint]);
  return facts;
}
function review(c,check) {
  if(!check.ticket) throw Error('未获得有效预检结果，请重新检测。');
  const until = Date.now()+300000;
  preflight = {ticket:check.ticket,until};
  $('edit').hidden = true;
  $('review').hidden = false;
  badge('stage','2 / 2 · 登记设备','ok');
  const values = [
    ['节点 ID',c.id],['调度端',c.url],['版本',check.version],['接单范围',c.followAgents?'全部现有和未来智能体，超过 256 个时回退':'仅手动名单'],
    ['手动名单',c.agents.map(describeAgent).join('、')],['标签',c.tags.join('、')||'无'],
    ['本机默认并发',c.slots],['控制端可调上限',c.slotCeiling??'跟随默认值 '+c.slots],
    ['证书',c.internal?'内部 CA':c.url.startsWith('https:')?'系统证书':'同机回环']
  ];
  if(c.format===registrationFormat) values.push(['登记后','请在调度端勾选智能体并开启接单。']);
  values.push(...connectionFacts(check,c.url));
  rows('summary',values);
  const tick = ()=>{
    const secs = Math.ceil((until-Date.now())/1000);
    if(secs<=0) {
      clearInterval(timer);
      $('code').value = '';
      $('enroll').disabled = $('code').disabled = true;
      set('limit','预检结果已过期，请返回并重新检查。');
    } else {
      set('limit','请在 '+Math.floor(secs/60)+' 分 '+(secs%60)+' 秒内完成本次登记。接入码的有效期以调度端为准。');
    }
  };
  $('code').disabled = $('enroll').disabled = false;
  $('code').value = '';
  timer = setInterval(tick,1000);
  tick();
  $('heading').scrollIntoView({block:'start'});
}
$('check').onclick = ()=>run('正在检查本机智能体和调度端连接。若 macOS 询问本地网络权限，请核对 node。尚未使用接入码…',async()=>{
  if($('json').value.trim()) throw Error('单行配置尚未应用，请先点击「应用配置」或清空该栏。');
  const config = draft();
  validate(config);
  if(config.internal&&!pem&&!status.caFingerprint) throw Error('请先选择并核对内部 CA 公有根证书。');
  const {slotCeiling,followAgents,...registration}=config;
  const {agents,tags,slots,...endpoint}=registration;
  const local=endpoint.format===registrationFormat ? {config:endpoint,scope:{agents,tags,slots}} : {config:registration};
  const result = await api('check',{...local,ca:config.internal?pem:'',slotCeiling,followAgents});
  review(config,result);
});
$('back').onclick = ()=>{
  editMode();
  feedback('');
};
$('enroll').onclick = ()=>run('正在向调度端登记，请勿关闭此页面…',async()=>{
  const code = $('code').value.trim();
  $('code').value = '';
  if(!preflight||Date.now()>=preflight.until) throw Error('预检结果已过期，请返回并重新检查。');
  if(!/^[a-zA-Z0-9_-]{32}$/.test(code)) throw Error('请核对 32 位接入码，仅含英文字母、数字、下划线或短横线。');
  const {ticket} = preflight;
  let result;
  try { result = await api('enroll',{ticket,code,addressHours:Number($('initialAddressHours').value)}); }
  finally { editMode(); }
  return afterWrite(result.id,result.message);
});
$('code').onkeydown = e=>{
  if(!e.isComposing && e.key==='Enter') {e.preventDefault();$('enroll').click();}
};
$('save').onclick = ()=>discardable()&&run('正在保存本机配置…',async()=>{
  if(conflict) throw Error('请重新加载当前配置。');
  const config = draft();
  validate(config);
  const {id,revision} = status.config;
  const {agents,tags,slots,slotCeiling,followAgents} = config;
  const result = await api('save',{id,revision,agents,tags,slots,slotCeiling,followAgents,noticeRevision});
  return afterWrite(id,result.message);
});
$('probe').onclick = ()=>run('正在验证已登记的 Worker 入口…',async()=>{
  $('probeResult').hidden = true;
  const result = await api('probe',{id:status.config.id});
  set('probeMessage',result.message);
  rows('probeFacts',[['调度端版本',result.version],...connectionFacts(result,status.config.url)]);
  $('probeResult').hidden = false;
  $('probeResult').scrollIntoView({block:'nearest'});
});

const delegationOptions={
  create:['创建新智能体','允许创建全新 ID 并加入本机手动名单，现有调度策略继续生效。'],
  agents:['追加接单成员','允许把本机已有的智能体加入手动名单。名单也会影响受限管理的操作范围。'],
  slots:['提高并发授权上限','允许调度端提高本机可调上限，最多 64 个任务。请根据实际负载调整。'],
  models:['切换本机模型','允许选用本机已配置的模型。服务商地址和密钥管理仍需单独授权。'],
  skills:['管理已安装技能','允许调整本机已安装技能的开关和智能体技能范围。'],
  upgrades:['升级 OpenClaw 稳定版','允许升级到本机检测出的官方稳定版。Worker 自身的远程升级需要单独授权。']
};
const requestDialog=$('requestDialog');
let reviewingRequest;
function showAccessRequest({accessRequest:r,config}){
  $('accessRequest').hidden=!r;
  if(!r)return;
  set('requestNote',config.id+' · Worker '+r.version+' · '+new Date(r.expiresAt).toLocaleString()+' 前有效。请在本机作出选择，升级本身不会改变权限。');
  set('requestIssue',r.problem);
  $('requestReview').disabled=!!r.problem;
}
function requestRows(target,items){
  $(target).replaceChildren(...items.map(([prior,text])=>{
    const item=document.createElement('li'),label=document.createElement('strong');
    label.className=prior===true?'prior':'';
    label.textContent=prior===null?'未包含':prior?'已开启':'将开启';
    item.append(label,document.createTextNode(text));
    return item;
  }));
}
function readyForRequest(){
  if(!status?.accessRequest||closed||busy)return false;
  if(changed()||conflict){
    configWarning('请先保存或还原本机接单配置，再核对托管申请。');
    return false;
  }
  return discardable();
}
function answerRequest(decision,confirm,hourly=false){
  const {config:{id,revision},accessRequest:{operation,preview}}=status;
  run('正在核对本机申请和授权状态…',async()=>{
    let result;
    try{result=await api('access',{id,revision,operation,preview,decision,confirm,hourly});}
    catch(error){
      // Some independent grants may already have been persisted.
      try{await load(id);}catch{$('workspace').hidden=true;}
      throw error;
    }
    return afterWrite(id,result.message);
  });
}
$('requestDecline').onclick=()=>{
  if(readyForRequest()&&window.confirm('拒绝 '+status.config.id+' 的本次托管申请？当前设置不会改变。'))
    answerRequest('declined');
};
$('requestReview').onclick=()=>{
  if(!readyForRequest()||status.accessRequest.problem)return;
  reviewingRequest=status;
  const {config,delegation,remote,share,policy,network,accessRequest:r}=status;
  set('requestTarget',config.id+' · '+config.url+' · Worker '+r.version+' · 操作号 '+r.operation);
  requestRows('requestDelegation',delegationKeys.map(k=>[delegation.grants[k],delegationOptions[k][1]]));
  requestRows('requestRemote',Object.entries(remote.labels).map(([key,label])=>[remote.grants[key],label]));
  requestRows('requestDevice',[
    ...(policy?[
      [policy.permissions.runtime,'调整并发、超时与本机允许的主模型、备用模型和图像模型。'],
      [policy.permissions.mac,'临时防止 Mac 休眠，每次最多 8 小时。']
    ]:[[null,'未能核对本机设备配置模块，跳过运行参数与临时防休眠。']]),
    [share.volumeMode==='write','读取并新增磁盘文件，含合规点号文件及后续挂载的本地数据卷。启动磁盘根目录只读。禁止删除和覆盖。']
  ]);
  $('requestHourly').checked=false;
  $('requestLocation').hidden=!network?.enabled||network.addressHours===1;
  set('requestLocationHint',!network?.enabled?'不更改本机定位设置。':network.addressHours===1?'参考地址仍每 1 小时更新。':
    '不勾选则保留当前设置（'+(network.addressHours?'每 '+network.addressHours+' 小时':'仅手动查询')+'）。');
  set('requestConfirmLabel','请输入当前节点 ID「'+config.id+'」确认以上授权');
  $('requestConfirm').value='';
  set('requestError','');
  requestDialog.showModal();
  // Start at the complete scope list, not at the checkbox or confirmation.
  $('requestHeading').focus({preventScroll:true});
  requestDialog.scrollTop=0;
};
$('requestCancel').onclick=()=>requestDialog.close();
requestDialog.onclose=()=>{
  reviewingRequest=undefined;
  $('requestConfirm').value='';
  $('requestHourly').checked=false;
};
$('requestForm').onsubmit=e=>{
  e.preventDefault();
  if(!reviewingRequest||reviewingRequest!==status||closed||busy)return;
  const confirm=$('requestConfirm').value.trim();
  if(confirm!==status.config.id){
    set('requestError','输入与当前节点 ID 不一致，请重新核对。');
    $('requestConfirm').focus();return;
  }
  const hourly=!$('requestLocation').hidden&&$('requestHourly').checked;
  requestDialog.close();
  answerRequest('accepted',confirm,hourly);
};
const delegationDialog=$('delegationDialog'),delegationKeys=Object.keys(delegationOptions);
let editingDelegation;
$('workspaceShareMode').onchange=()=>{$('workspaceShares').hidden=$('workspaceShareMode').value==='off';};
const diskModes={off:'仅识别磁盘',read:'允许读取',write:'允许读取和新增'};
$('volumeMode').onchange=()=>{
  const mode=$('volumeMode').value;
  set('volumeHint',mode==='off'?'调度端仅显示磁盘列表，不能通过磁盘入口查看文件。':
    '管理员可浏览并读取文件'+(mode==='write'?'，在可写磁盘新增文件':'')+'。实际权限以上方磁盘清单为准。');
};
function showDisks(share){
  const volumes=share.volumes||[];
  badge('volumeBadge','已识别 '+volumes.length+' 个位置',volumes.length?'ok':'');
  $('volumeList').replaceChildren(...volumes.map(({label,mode})=>{
    const row=document.createElement('li'),name=document.createElement('span'),state=document.createElement('span');
    name.textContent=label;
    state.className='badge';
    state.dataset.kind=mode==='read'||mode==='write'?'info':'';
    state.textContent=diskModes[mode]||'未开放';
    row.append(name,state);
    return row;
  }));
  if(!volumes.length){
    const note=document.createElement('li');
    note.textContent='未检测到可用磁盘，请核对挂载状态后重新检测。';
    $('volumeList').append(note);
  }
  $('volumeMode').value=share.volumeMode||'off';
  $('volumeMode').onchange();
  const extra=[
    share.folders?.length&&share.folders.length+' 个文件夹',
    share.mode!=='off'&&'专用目录',
    share.spaces?.length&&share.spaces.length+' 个工作区'
  ].filter(Boolean);
  set('shareExtraStatus',extra.length?'仍在单独共享 '+extra.join('、'):'');
}
function addGrantRow(f){
  const row=document.createElement('article'),head=document.createElement('div'),title=document.createElement('b');
  const pair=document.createElement('div'),label=document.createElement('label'),mode=document.createElement('label');
  const input=document.createElement('input'),select=document.createElement('select'),remove=document.createElement('button');
  title.textContent=f.leaf;
  remove.type='button';remove.className='plain danger';remove.textContent='移除';
  remove.onclick=()=>{row.remove();$('addDiskGrant').disabled=false;};
  head.className='line';head.append(title,remove);
  input.maxLength=48;input.value=f.label;input.autocomplete='off';input.placeholder='给管理员看的名称';
  label.append('共享别名',input);
  select.append(new Option('只允许读取','read'),new Option('允许读取和新增','write'));select.value=f.mode;
  mode.append('访问权限',select);
  pair.className='pair';pair.append(label,mode);row.append(head,pair);
  row.grant=()=>({...(f.id?{id:f.id}:{pick:f.pick}),label:input.value.trim(),mode:select.value});
  $('diskGrants').append(row);
  $('addDiskGrant').disabled=$('diskGrants').childElementCount>=8;
}
$('addDiskGrant').onclick=()=>run('请在 macOS 窗口中选择业务文件夹…',async()=>{
  const {id,revision}=status.config;
  const f=await api('pickFolder',{id,revision,shareRevision:status.share.revision});
  addGrantRow({...f,label:f.leaf.slice(0,48),mode:'read'});
  return '请核对别名与权限，在下方输入本机节点 ID 并保存。';
});
$('fileShareApply').onclick=()=>{
  if(!status?.config?.managed||!status.share)return;
  if(changed()||conflict)return configWarning('请先保存本机配置或还原修改，再编辑文件共享。');
  const {id,revision}=status.config,confirm=$('fileShareConfirm').value;
  if(confirm!==id){feedback('请核对本机节点 ID。',true);return;}
  const shareRevision=status.share.revision,mode=$('fileShareMode').value,volumeMode=$('volumeMode').value;
  const access=$('workspaceShareMode').value,spaces=access==='off'?[]:[...$('workspaceShares').querySelectorAll('input:checked')].map(c=>c.value);
  if(access!=='off'&&(spaces.length<1||spaces.length>16)){$('shareExtras').open=true;feedback('请勾选 1 至 16 个工作区。',true);return;}
  const folders=Array.from($('diskGrants').children,row=>row.grant());
  if(folders.some(f=>!f.label)||new Set(folders.map(f=>f.label.normalize('NFKC').toLowerCase())).size!==folders.length){
    $('shareExtras').open=true;feedback('请为每个共享文件夹填写不同的别名。',true);return;
  }
  if(!discardable('share'))return;
  run('正在核对本机目录和共享授权…',async()=>{
    const r=await api('share',{id,revision,shareRevision,mode,volumeMode,confirm,spaces,access,folders});
    return afterWrite(id,r.message);
  });
};
$('localRemoteSave').onclick=()=>{
  if(!status?.config?.managed||!status.remote)return;
  if(changed()||conflict)return configWarning('请先保存本机配置或还原修改，再保存远程管理授权。');
  const {id,revision}=status.config,confirm=$('localRemoteConfirm').value;
  if(confirm!==id){feedback('请核对本机节点 ID。',true);return;}
  const grants=Object.fromEntries([...$('localRemoteOptions').querySelectorAll('input')].map(c=>[c.value,c.checked]));
  const remoteRevision=status.remote.revision;
  if(!discardable('remote'))return;
  run('正在保存远程管理授权…',async()=>{
    const result=await api('remote',{id,revision,remoteRevision,grants,confirm});
    return afterWrite(id,result.message);
  });
};
function showDelegation({config,delegation,share,openclaw,remote}){
  $('localRemoteCard').hidden=!config?.managed||!remote;
  if(config?.managed&&remote){
    $('localRemoteConfirm').value='';
    const rows=new Map();
    $('localRemoteOptions').replaceChildren(...Object.entries(remote.labels).map(([k,text])=>{
      const c=document.createElement('input'),label=document.createElement('label');
      c.type='checkbox';c.value=k;c.defaultChecked=!!remote.grants[k];
      rows.set(k,c);
      label.append(c,document.createTextNode(' '+text));
      return label;
    }));
    const sync=()=>{
      for(const [k,c] of rows){
        const root=['mac','claw','market'].includes(k)?null:['apps','startup','updates'].includes(k)?'mac':'claw';
        const blocked=root&&!rows.get(root).checked||k==='workspace'&&!rows.get('workspaceRead').checked;
        if(blocked)c.checked=false;
        c.disabled=!!blocked;
      }
    };
    $('localRemoteOptions').onchange=sync;sync();
  }
  $('diskGrants').replaceChildren();$('addDiskGrant').disabled=false;
  for(const f of share?.folders||[])addGrantRow(f);
  $('fileShareCard').hidden=!config?.managed||!share;
  set('fileShareUnavailable',!config?.managed?'如需文件共享，请在「配置执行机.command」开启受限管理，再重新检测。':
    !share?'文件共享暂不可用，请检查本机 Worker 版本和配置后重新检测。':'');
  if(config?.managed&&share){
    showDisks(share);
    set('fileSharePath','Worker 安装目录下的 ClawPool-Shared-'+config.id+'。文件大小和类型由调度端传输策略控制。');
    $('workspaceShareMode').value=share.access||'off';
    $('workspaceShares').replaceChildren(...[...new Set([...(openclaw?.agents||[]),...(share.spaces||[])])].map(id=>{
      const c=document.createElement('input'),label=document.createElement('label');
      c.type='checkbox';c.value=id;c.defaultChecked=!!share.spaces?.includes(id);
      const name=openclaw?.inventory?.find(a=>a.id===id)?.name;
      label.append(c,document.createTextNode(' '+(name?name+' · ':'')+id+(openclaw?.agents.includes(id)?'':' · 未检测到，请取消勾选')));
      return label;
    }));
    $('workspaceShareMode').onchange();
    $('fileShareMode').value=share.mode;$('fileShareConfirm').value='';
  }
  $('delegationCard').hidden=!config;
  $('delegationActions').hidden=!config?.managed||!delegation;
  const selected=delegationKeys.filter(k=>delegation?.grants[k]);
  badge('delegationBadge',!config?.managed?'只读探测':!delegation?'需检查':selected.length?selected.length+' / 6 项':'未授权',
    !config?.managed?'':!delegation?'warn':selected.length?'ok':'');
  set('delegationHint',!config?.managed?'如需由调度端直接发起操作，请先在「配置执行机.command」开启受限管理。':
    !delegation?'请核对本机执行机包和授权文件权限，重新检测后再编辑。':
    '每项只需授权一次。仅对本次登记生效，可随时撤销。');
  set('delegationEnabled',selected.map(k=>delegationOptions[k][0]).join('、'));
}
function previewDelegation(){
  const grants=Object.fromEntries(delegationKeys.map(k=>[k,$('delegation-'+k).checked]));
  const before=editingDelegation.delegation.grants;
  const add=delegationKeys.filter(k=>grants[k]&&!before[k]);
  const remove=delegationKeys.filter(k=>!grants[k]&&before[k]);
  const same=!add.length&&!remove.length,empty=!Object.values(grants).some(Boolean);
  set('delegationPreview',same?'托管范围未变化。':empty?'将撤销本次登记的全部托管权限。':
    '将新增 '+add.length+' 项，撤销 '+remove.length+' 项。');
  $('delegationPreview').toggleAttribute('data-warning',!same&&empty);
  $('delegationClear').disabled=empty;
  $('delegationApply').disabled=same;
  $('delegationApply').className=!same&&empty?'danger':'primary';
  $('delegationApply').textContent=!same&&empty?'撤销全部托管':'保存托管范围';
  return same?null:grants;
}
$('delegationEdit').onclick=()=>{
  if(!status?.config?.managed||!status.delegation||busy||closed)return;
  if(changed()||conflict)return configWarning('请先保存本机配置或还原修改，再编辑托管范围。');
  editingDelegation=status;
  const {id,url}=status.config;
  set('delegationTarget','本机 '+id+' · '+url);
  set('delegationConfirmLabel','请输入节点 ID「'+id+'」确认更改');
  set('delegationError','');
  $('delegationConfirm').value='';
  $('delegationOptions').replaceChildren(...delegationKeys.map(key=>{
    const [name,note]=delegationOptions[key];
    const label=document.createElement('label'),box=document.createElement('input');
    label.className='tick';
    box.type='checkbox';
    box.id='delegation-'+key;
    box.checked=status.delegation.grants[key];
    const text=document.createElement('span'),help=document.createElement('small');
    help.textContent=note;
    text.append(name,help);
    label.append(box,text);
    return label;
  }));
  previewDelegation();
  delegationDialog.showModal();
  delegationDialog.scrollTop=0;
};
$('delegationForm').oninput=()=>{set('delegationError','');previewDelegation()};
$('delegationClear').onclick=()=>{
  for(const key of delegationKeys)$('delegation-'+key).checked=false;
  previewDelegation();
};
$('delegationCancel').onclick=()=>delegationDialog.close();
delegationDialog.onclose=()=>{
  editingDelegation=null;
  $('delegationOptions').replaceChildren();
  $('delegationConfirm').value='';
};
$('delegationForm').onsubmit=e=>{
  e.preventDefault();
  if(!editingDelegation||editingDelegation!==status||busy||closed)return;
  const grants=previewDelegation();
  if(!grants)return;
  const {id,revision}=editingDelegation.config,delegationRevision=editingDelegation.delegation.revision;
  const confirm=$('delegationConfirm').value.trim();
  if(confirm!==id){
    set('delegationError','输入与当前节点 ID 不一致，请重新核对。');
    $('delegationConfirm').focus();
    return;
  }
  if(!discardable())return;
  delegationDialog.close();
  run('正在保存调度端托管范围…',async()=>{
    const result=await api('delegation',{id,revision,delegationRevision,confirm,grants});
    return afterWrite(id,result.message);
  });
};

// Keep the redacted service inventory separate from the authorization list.
// Neither collecting nor editing a permission ever needs a provider key.
const policyDialog=$('policyDialog');
let editingPolicy,policyRows=[];
function showPolicy(data){
  const managed=data.config?.managed,policy=data.policy;
  $('policyCard').hidden=!data.config;
  $('policyActions').hidden=$('policyScope').hidden=!managed||!policy;
  if(!managed||!policy){
    rows('policyScope',[]);
    badge('policyBadge',managed?'需检查':'只读探测',managed?'warn':'');
    set('policyHint',managed?'未能读取本机授权。请检查执行机包、配置和文件权限，再重新检测。':
      '如需允许调度端调整运行参数、模型和临时防休眠，请先在「配置执行机.command」开启受限管理。');
    return;
  }
  const {runtime,mac,providers}=policy.permissions;
  const any=runtime||mac||providers.length;
  badge('policyBadge',any?'已配置':'未授权',any?'ok':'');
  rows('policyScope',[
    ['运行参数',runtime?'允许':'关闭'],['临时防休眠',mac?'允许':'关闭'],
    ['模型服务商',providers.length+' 个'],['密钥管理',providers.filter(p=>p.keys).length+' 个服务商']
  ]);
  set('policyHint',policy.reason||'按服务商限定模型参数、请求地址和密钥管理。调度端无法查看原密钥。');
}
function providerChoice(provider,grant,index){
  const {id,baseUrl,create,profile}=provider;
  // Never silently transfer an old permission to a changed auth-profile URL.
  const shifted=profile&&grant&&(grant.urls.length!==1||grant.urls[0]!==baseUrl);
  const editable=provider.editable&&!shifted;
  const box=document.createElement('div');
  box.className='policyProvider';
  function tick(parent,label,checked){
    const row=document.createElement('label'),input=document.createElement('input');
    row.className='tick';
    input.type='checkbox';
    input.checked=checked;
    row.append(input,document.createTextNode(label));
    parent.append(row);
    return input;
  }
  const enabled=tick(box,id+' · '+(editable?(create?'允许创建专用服务商':'允许管理模型参数'):grant?'仅可取消原授权':'仅供查看'),!!grant);
  enabled.className='policyGrant';
  enabled.disabled=!editable&&!grant;
  const endpoint=document.createElement('code');
  endpoint.textContent=baseUrl||(create?'需填入 HTTPS 地址并授权密钥管理':'当前地址已隐藏或未配置');
  box.append(endpoint);
  const detail=document.createElement('div'),label=document.createElement('label'),urls=document.createElement('textarea');
  label.textContent='精确允许的请求地址';
  urls.id='policyUrl'+index;
  label.htmlFor=urls.id;
  urls.setAttribute('data-url-list','');
  urls.rows=2;
  urls.maxLength=2568;
  urls.setAttribute('autocapitalize','off');
  urls.setAttribute('spellcheck','false');
  urls.value=grant?grant.urls.join('\n'):baseUrl;
  urls.readOnly=!editable||!!profile;
  if(profile&&editable){
    urls.value=baseUrl;
    label.textContent='仅允许当前地址。独立认证档案可能优先于这里的密钥。';
  }
  if(shifted)label.textContent='地址或认证配置已变化，请先撤销原授权，核对后再重新授权。';
  urls.placeholder='https://gateway.example.com/v1';
  detail.append(label,urls);
  const keys=tick(detail,'允许轮换或清除该服务商的密钥',!!grant?.keys);
  keys.disabled=!editable;
  detail.hidden=!enabled.checked;
  box.append(detail);
  $('policyProviders').append(box);
  return {id,enabled,detail,urls,keys,create,editable};
}
function approvedAddress(s,keys){
  if(s.length>320||!/^https?:\/\/(?:[A-Za-z0-9._-]+|\[[a-fA-F0-9:]+\])(?::[0-9]{1,5})?(?:\/[A-Za-z0-9._~/-]*)?$/.test(s))return false;
  let u;
  try{u=new URL(s)}catch{return false}
  const path=s.slice(s.indexOf('://')+3).replace(/^[^/]*/,'');
  return s===u.origin+path&&u.port!=='0'&&!path.includes('//')&&!path.split('/').some(p=>p==='.'||p==='..')&&
    (u.protocol==='https:'||!keys&&['localhost','127.0.0.1','[::1]'].includes(u.hostname));
}
function previewPolicy(){
  if(!editingPolicy)return;
  const next={runtime:$('policyRuntime').checked,mac:$('policyMac').checked,providers:[]};
  let issue='';
  for(const row of policyRows){
    row.detail.hidden=!row.enabled.checked;
    if(!row.enabled.checked)continue;
    const keys=row.keys.checked,urls=row.urls.value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
    const bad=row.create&&!keys||!urls.length||urls.length>8||new Set(urls).size!==urls.length||!urls.every(v=>approvedAddress(v,keys));
    row.urls.setAttribute('aria-invalid',String(bad));
    if(!row.editable&&!issue)issue='请先核对 '+row.id+'。当前不可管理，请取消勾选后再保存。';
    if(row.create&&!keys&&!issue)issue='创建 '+row.id+' 需要同时允许密钥管理。';
    if(bad&&!issue)issue='请核对 '+row.id+' 的请求地址。需填写 1 至 8 个不同的规范地址，开启密钥管理时仅允许 HTTPS。';
    next.providers.push({id:row.id,urls,keys});
  }
  if(next.providers.length>64)issue='每台设备最多授权 64 个服务商。';
  const canonical=p=>JSON.stringify({...p,providers:[...p.providers].sort((a,b)=>a.id.localeCompare(b.id))});
  const same=canonical(next)===canonical(editingPolicy.policy.permissions);
  const empty=!next.runtime&&!next.mac&&!next.providers.length;
  set('policyPreview',issue||(same?'当前授权未变更。':empty?'将撤销本机设备配置授权。':
    '保存后允许运行参数调整 '+(next.runtime?'是':'否')+' · 临时防休眠 '+(next.mac?'是':'否')+' · 服务商 '+
    next.providers.length+' 个 · 密钥管理 '+next.providers.filter(p=>p.keys).length+' 个'));
  $('policyPreview').toggleAttribute('data-warning',!!issue||empty&&!same);
  $('policyApply').disabled=!!issue||same;
  $('policyApply').textContent=empty&&!same?'撤销全部配置授权':'保存授权';
  $('policyApply').className=empty&&!same?'danger':'primary';
  return !issue&&!same?next:null;
}
$('policyEdit').onclick=()=>{
  if(!status?.config?.managed||!status.policy||busy||closed)return;
  if(changed()||conflict)return configWarning('请先保存本机配置或还原修改，再编辑授权。');
  editingPolicy=status;
  const {id}=status.config,{permissions,providers}=status.policy;
  set('policyTarget','仅允许当前节点 '+id+' 的调度端管理员调整以下设置。取消勾选可撤销对应权限。');
  set('policyConfirmLabel','请输入节点 ID「'+id+'」确认更改');
  $('policyConfirm').value='';
  $('policyRuntime').checked=permissions.runtime;
  $('policyMac').checked=permissions.mac;
  $('policyProviders').replaceChildren();
  const choices=[...providers];
  for(const grant of permissions.providers)
    if(!choices.some(p=>p.id===grant.id))choices.push({id:grant.id,editable:false});
  policyRows=choices.map((p,i)=>providerChoice(p,permissions.providers.find(g=>g.id===p.id),i));
  if(!choices.length)set('policyProviders','暂未检测到模型服务商。');
  set('policyError','');
  previewPolicy();
  policyDialog.showModal();
  policyDialog.scrollTop=0;
};
$('policyForm').oninput=()=>{set('policyError','');previewPolicy()};
$('policyCancel').onclick=()=>policyDialog.close();
policyDialog.onclose=()=>{
  editingPolicy=null;
  policyRows=[];
  $('policyProviders').replaceChildren();
  $('policyConfirm').value='';
};
$('policyForm').onsubmit=e=>{
  e.preventDefault();
  if(!editingPolicy||status!==editingPolicy||closed||busy)return;
  const permissions=previewPolicy();
  if(!permissions)return;
  const {id,revision}=editingPolicy.config,policyRevision=editingPolicy.policy.revision;
  const confirm=$('policyConfirm').value.trim();
  if(confirm!==id){
    set('policyError','输入与当前节点 ID 不一致，请重新核对。');
    $('policyConfirm').focus();
    return;
  }
  if(!discardable())return;
  policyDialog.close();
  run('正在保存设备配置授权…',async()=>{
    const result=await api('policy',{id,revision,policyRevision,permissions,confirm});
    return afterWrite(id,result.message);
  });
};

// This local editor changes just the upgrade allowlist. It never enables management,
// restarts the Worker, contacts a registry or triggers the upgrade itself.
const upgradeDialog=$('upgradeDialog');
let upgradingProfile;
function showUpgradeAccess(config,stable,data){
  $('upgradeCard').hidden=!config;
  $('upgradeList').replaceChildren();
  if(!config)return;
  const {managed,upgradeVersions:list}=config;
  $('upgradeActions').hidden=!managed;
  const advanced=$('upgradeAdvanced');
  const key=config.id+'/'+!!stable;
  if(advanced.dataset.key!==key)advanced.open=!stable;
  advanced.dataset.key=key;
  $('upgradeSummary').hidden=!stable;
  set('clawCurrent',data.openclaw?.version||'未知');
  set('clawLatest',data.upgrade?.latest||'待核验');
  set('clawStatus',data.upgrade?.status||'请重新检测');
  if(!list?.length)$('upgradeList').textContent=list?'未设置固定版本':'清单格式有误';
  $('stableAccess').hidden=!status?.delegation;
  $('stableAccess').textContent=stable?'管理稳定版托管':'开启稳定版托管';
  badge('upgradeState',!managed?'只读探测':!list?'需检查':stable?'稳定版托管':list.length?list.length+' 个固定版':'未授权',
    list?.length||stable?'ok':managed?'warn':'');
  set('upgradeHint',!managed?'请先在本机「配置执行机.command」核对受限管理权限，启用后重新检测。':
    !list?'固定版本清单格式有误，请重新填写完整清单。':
    '可一次授权官方稳定版，今后由调度端发起单台或批量升级。');
  $('upgradeHint').hidden=!!stable&&!!list;
  $('upgradeState').hidden=!!stable&&!!list;
  for(const version of list||[]){
    const value=document.createElement('span');
    value.textContent=version;
    $('upgradeList').append(value);
  }
}
function previewUpgradeAccess(){
  const before=upgradingProfile?.upgradeVersions;
  const raw=$('upgradeVersions').value.trim();
  const list=raw?raw.split(/[,\s，]+/).filter(Boolean):[];
  const valid=(!raw||list.length>0)&&list.length<=128&&list.every(v=>/^20\d\d\.\d{1,2}\.\d{1,2}(?:-\d{1,4})?$/.test(v))&&
    new Set(list).size===list.length;
  const same=JSON.stringify(before)===JSON.stringify(list);
  set('upgradePreview',!valid?'请逐项核对固定版本的格式、重复项和数量。':
    same?'当前授权未变更。':!list.length?'保存后将撤销全部固定版本授权。':
    !before?'将替换原无效清单，保存 '+list.length+' 个版本。':
    '将保存 '+list.length+' 个版本，新增 '+list.filter(v=>!before.includes(v)).length+' 个，移除 '+before.filter(v=>!list.includes(v)).length+' 个。');
  $('upgradePreview').toggleAttribute('data-warning',!valid||!list.length);
  $('upgradeApply').disabled=!valid||same;
  $('upgradeApply').textContent=list.length?'保存升级授权':'撤销固定版本授权';
  $('upgradeApply').className=list.length?'primary':'danger';
  return valid&&!same?list:null;
}
$('stableAccess').onclick=()=>{
  $('delegationEdit').click();
  if(!delegationDialog.open)return;
  const box=$('delegation-upgrades');
  box.checked=true;
  previewDelegation();
  box.focus();
  box.scrollIntoView({block:'center'});
};
$('upgradeEdit').onclick=()=>{
  if(!status?.config?.managed||busy||closed)return;
  if(changed()||conflict)return configWarning('请先保存本机配置或还原修改，再编辑升级授权。');
  upgradingProfile=status.config;
  const {id,upgradeVersions}=upgradingProfile;
  set('upgradeTarget','当前节点 '+id+' · 已检测版本 '+(status.openclaw.version||'未知'));
  set('upgradeConfirmLabel','请输入节点 ID「'+id+'」确认更改');
  $('upgradeConfirm').value='';
  $('upgradeVersions').value=(upgradeVersions||[]).join('\n');
  set('upgradeError','');
  previewUpgradeAccess();
  upgradeDialog.showModal();
  $('upgradeVersions').focus();
};
$('upgradeVersions').oninput=()=>{set('upgradeError','');previewUpgradeAccess();};
$('upgradeCancel').onclick=()=>upgradeDialog.close();
upgradeDialog.onclose=()=>{
  upgradingProfile=null;
  $('upgradeVersions').value=$('upgradeConfirm').value='';
};
$('upgradeForm').onsubmit=e=>{
  e.preventDefault();
  const versions=previewUpgradeAccess(),config=upgradingProfile;
  if(!versions||!config||status.config!==config||closed||busy)return;
  const confirm=$('upgradeConfirm').value.trim();
  if(config.id!==confirm){
    set('upgradeError','输入与当前节点 ID 不一致，请重新核对。');
    $('upgradeConfirm').focus();
    return;
  }
  const {id,revision}=config;
  if(!discardable())return;
  upgradeDialog.close();
  run('正在保存本机升级授权…',async()=>{
    const result=await api('upgrades',{id,revision,versions,confirm});
    return afterWrite(id,result.message);
  });
};

const dialog = $('serviceDialog');
for(const [verb,[label,hint]] of Object.entries(actions)) {
  $(verb).onclick = ()=>{
    if(!status?.config || busy || closed) return;
    if(changed()||conflict) return feedback('请先保存本机配置或还原修改，再管理登录服务和升级授权。',true);
    const delegate=verb.endsWith('UpgradeAccess');
    if(delegate&&!status.upgradeAccess)return;
    pendingService = {id:status.config.id,action:verb};
    if(delegate)Object.assign(pendingService,{revision:status.config.revision,accessRevision:status.upgradeAccess.revision});
    set('serviceTitle',label);
    set('serviceText',delegate?status.config.id+' · '+status.config.url+'。'+hint:hint);
    $('upgradeAccessScope').hidden=verb!=='allowUpgradeAccess';
    set('confirmLabel','请输入节点 ID「'+status.config.id+'」确认');
    set('serviceError','');
    $('confirm').value = '';
    $('serviceApply').textContent = label;
    $('serviceApply').className = verb==='uninstall'||verb.startsWith('deny')?'danger':'primary';
    dialog.showModal();
    if(verb==='allowUpgradeAccess'){
      $('serviceTitle').focus({preventScroll:true});
      dialog.scrollTop=0;
    }else $('confirm').focus();
  };
}
$('serviceCancel').onclick = ()=>dialog.close();
dialog.onclose = ()=>{pendingService=null;$('confirm').value='';};
$('serviceForm').onsubmit = e=>{
  e.preventDefault();
  const confirm = $('confirm').value.trim(), plan = pendingService;
  if(!plan || plan.id!==confirm || plan.id!==status.config?.id) {
    set('serviceError','输入与当前节点 ID 不一致，请重新核对。');
    return;
  }
  if(!discardable())return;
  dialog.close();
  const delegate=plan.action.endsWith('UpgradeAccess');
  run(delegate||plan.action.endsWith('Updates')?'正在保存本机授权…':'正在更新本机登录服务…',async()=>{
    const result = delegate?await api('upgradeAccess',{id:plan.id,revision:plan.revision,
      accessRevision:plan.accessRevision,enabled:plan.action==='allowUpgradeAccess',confirm}):
      await api('service',{...plan,confirm});
    return afterWrite(plan.id,result.message);
  });
};
$('close').onclick = ()=>{
  if((changed()||preflight) && !window.confirm('关闭面板将放弃尚未提交的内容。确认关闭吗？')) return;
  if(!discardable())return;
  run('正在关闭本机面板…',async()=>{
    const result = await api('close');
    finish(result?.message || '本机控制台已关闭，Worker 运行状态不变。');
  });
};
window.addEventListener('pagehide',()=>{$('code').value='';});
token = readSession();
if(!/^[a-f0-9]{64}$/i.test(token || '')) finish('本页面缺少有效的本机访问凭据。');
else run('正在检测本机硬件、OpenClaw 和登录服务…',()=>load());

function gibText(n){return !Number.isFinite(n)?null:n>=1024?Math.floor(n/1024*1000)/1000+' TiB':n+' GiB';}
