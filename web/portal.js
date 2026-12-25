'use strict';

const appStatusNames={active:'有效',expired:'已过期',revoked:'已撤销'};
const appChecks={unread:'未读绑定清单',expiring:'7 天内到期',limited:'额度已满',waiting:'无能力可接单'};
const expiryBands={lapsed:'刚过期',urgent:'24 小时内',upcoming:'1 至 7 天'};
const appPlatforms={'':'未标注平台',dify:'Dify',n8n:'n8n',openclaw:'OpenClaw',paperclip:'Paperclip',coze:'扣子 / Coze',langchain:'LangChain / LangGraph',mcp:'MCP 客户端',http:'HTTP / OpenAPI',custom:'自研系统',other:'其他平台'};
const appEnvironments={'':'未标注环境',development:'开发环境',staging:'测试与预发布',production:'生产环境'};
const appFilters={...appStatusNames,...appChecks,paused:'已暂停新单',production:'生产环境',staging:'测试与预发布',development:'开发环境',
  unassigned:'未标注负责人',expiry:'到期巡检',lapsed:'过去 24 小时已过期',urgent:'24 小时内到期',upcoming:'超过 24 小时至 7 天内到期'};
function appLabels(a){
  return [appPlatforms[a.platform||''],appEnvironments[a.environment||''],a.ownerLabel||'未标注负责人'];
}
const expiryFilter=key=>key==='expiry'||Object.hasOwn(expiryBands,key);
function expiryBand(app){
  const day=86400000,delta=app.expiresAt-pool.now;
  if(app.revokedAt!=null||!Number.isSafeInteger(delta)||delta<=-day||delta>7*day)return '';
  return delta<=0?'lapsed':delta<=day?'urgent':'upcoming';
}
function expiryBoard(items,filter){
  const counts={lapsed:0,urgent:0,upcoming:0};
  for(const item of items)if(item.band)counts[item.band]++;
  return `<section class="panel exBoard" aria-label="到期巡检">
    <div><h2>到期巡检</h2><a href="#apps">全部应用</a>${expiryNoticesEntry()}</div>
    <p>按关键词统计过去 24 小时已过期、未来 7 天内到期的令牌。已撤销的应用不计入。</p>
    <div role="group" aria-label="按到期时间筛选">${Object.entries(expiryBands).map(([key,label])=>
      `<a href="#apps/?state=${filter===key?'expiry':key}" data-app-view data-band="${key}" ${filter===key?'aria-current="true"':''}>
      <span>${label}</span><strong>${counts[key]}</strong></a>`).join('')}</div>
    <small>按本地时间显示。轮换前请通知调用方，旧令牌会立即失效。</small>
  </section>`;
}

// Only a known status and optional exact ID can be bookmarked. Keep free
// text in this signed-in tab, indexed by opaque browser history markers.
const appSearches=new Map();
function appRoute(){
  if(location.hash==='#apps')return {id:'',state:''};
  const m=/^#apps\/([a-zA-Z0-9][a-zA-Z0-9_-]{0,63})?(?:\?state=([a-zA-Z]+))?$/.exec(location.hash);
  if(!m||(!m[1]&&!m[2])||(m[2]&&!Object.hasOwn(appFilters,m[2])))return null;
  return {id:m[1]||'',state:m[2]||''};
}
function appHash(id,state){
  return '#apps'+(id||state?'/'+encodeURIComponent(id):'')+(state?'?state='+state:'');
}
function restoreAppSearch(){
  const route=appRoute();
  if(!route)return;
  $('#status').value=route.state;
  const saved=appSearches.get(history.state?.appKey);
  if(saved?.hash===location.hash&&saved.owner===pool.user.id&&activeToken===sessionStorage.getItem(tokenKey))
    $('#search').value=saved.q;
}
function appMarker(hash){
  const q=$('#search').value;
  if(!q||invalidSearchText(q,256))return null;
  const appKey=crypto.getRandomValues(new Uint32Array(4)).join('-');
  appSearches.set(appKey,{hash,q,owner:pool.user.id});
  if(appSearches.size>32)appSearches.delete(appSearches.keys().next().value);
  return {appKey};
}
function filterApps(){
  const current=appRoute(),filter=$('#status').value;
  // Never convert a malformed app link into an implicit first selection.
  if(current){
    const hash=appHash(current.id,filter);
    history.replaceState(appMarker(hash),'',hash);
  }
  render();
}
const boundAppId=id=>typeof id==='string'&&portalId.test(id)&&!aoSecret.test(id)&&
  !['prototype','constructor'].includes(id.toLowerCase());
function catalogRead(app){
  const at=app.catalogReadAt;
  return appStatus(app)==='active'&&Number.isSafeInteger(at)&&at>=app.createdAt&&at<=pool.now&&at<app.expiresAt;
}
function catalogStamp(app){
  if(!boundAppId(app.id))return '<span class="abPending">应用 ID 不适合用于绑定地址，请新建应用。</span>';
  if(catalogRead(app))return `<span class="abRead">已读绑定清单</span><span>首次读取 · ${esc(date(app.catalogReadAt))}</span>`;
  return `<span class="abPending">未读绑定清单</span><span>请用当前令牌和绑定地址查询能力</span>`;
}
function inspectApp(app){
  const state=appStatus(app),quota=appQuota(app),flags=[];
  if(app.environment)flags.push(app.environment);
  if(!app.ownerLabel)flags.push('unassigned');
  if(app.submissionsPaused&&state!=='revoked')flags.push('paused');
  if(state==='active'){
    if(!catalogRead(app))flags.push('unread');
    if(app.expiresAt-pool.now<=7*86400000)flags.push('expiring');
    if(quota?.blockers.length)flags.push('limited');
    if(!app.capabilities.some(cap=>cap.availability==='ready'))flags.push('waiting');
  }
  return {app,state,quota,flags,band:expiryBand(app)};
}
function checklist(items,filter){
  const totals=Object.fromEntries(Object.keys(appChecks).map(key=>[key,0]));
  for(const {flags} of items)for(const key of flags)if(Object.hasOwn(totals,key))totals[key]++;
  return `<section class="panel abChecks" aria-label="应用巡检">
    <div><h2>应用巡检</h2><small>有效应用 · ${items.filter(i=>i.state==='active').length} 个</small></div>
    <div role="group" aria-label="按巡检结果筛选">${Object.entries(appChecks).map(([key,label])=>
      `<button type="button" data-app-check="${key}" aria-pressed="${key===filter}">
        <span>${label}</span><strong>${totals[key]}</strong></button>`).join('')}</div>
    <small>按当前关键词统计，一个应用可以同时符合多项条件。再点一次取消筛选。</small>
    <div class="exEntry"><a data-app-view href="#apps/?state=expiry">${icon('clock')}到期巡检 <b>${items.filter(i=>i.band).length}</b></a>
      <a data-app-view href="${filter==='paused'?'#apps':'#apps/?state=paused'}" ${filter==='paused'?'aria-current="true"':''}>已暂停新单 <b>${items.filter(i=>i.flags.includes('paused')).length}</b></a>
      ${expiryNoticesEntry()}</div>
  </section>`;
}
const capStatusNames={ready:'可接单',busy:'繁忙',unavailable:'暂不可用'};
const appStatus=app=>app.revokedAt!=null?'revoked':app.expiresAt<=pool.now?'expired':'active';
const appById=id=>pool.apps.find(a=>a.id===id);
const appEndpoint=(id,action)=>endpoint('apps',id,action);
const appCount=v=>Number.isFinite(v)?v.toLocaleString('zh-CN'):'—';
const hasAgent=n=>nodeStatus(n)==='online' && n.agents?.length;
const tickMark=ok=>ok?icon('check'):icon('clock');
const approvalCount=()=>pool.appApprovalCount??pool.appApprovals.length;
const localAppOrigin=()=>location.protocol==='http:' && ['localhost','127.0.0.1','[::1]'].includes(location.hostname);
const apiOrigin=()=>pool.appUrl || (localAppOrigin()?location.origin:'http://127.0.0.1:4310');
// Only inspect published settings. Never probe an endpoint or infer that a
// host is reachable from the calling platform based on this browser.
function applicationEntry(locationType='local'){
  const origin=apiOrigin(),url=new URL(origin),host=url.hostname.toLowerCase().replace(/\.$/,'');
  // Match literal addresses only. A DNS name such as 127.example.com is not loopback.
  // URL normalizes IPv4-mapped IPv6 addresses to two hexadecimal groups.
  const mapped=/^\[::ffff:([0-9a-f]+):([0-9a-f]+)\]$/.exec(host);
  const address=mapped?mapped.slice(1).flatMap(s=>[parseInt(s,16)>>8,parseInt(s,16)&255]):
    /^\d+\.\d+\.\d+\.\d+$/.test(host)?host.split('.').map(Number):[];
  const [a,b]=address;
  const loopback=host==='[::1]'||host==='localhost'||host.endsWith('.localhost')||a===127;
  const privateHost=loopback||host.endsWith('.local')||!host.includes('.')&&!host.includes(':')||
    a===10||(a===192&&b===168)||(a===169&&b===254)||(a===172&&b>=16&&b<=31)||
    (a===100&&b>=64&&b<=127)||/^\[(?:f[cd]|fe[89ab])/.test(host);
  // The local HTTP port deliberately serves all paths in a single-host install.
  const other=url.protocol==='https:'&&[pool.workerUrl,pool.mobileUrl].some(v=>v&&new URL(v,location.href).origin===origin);
  const elsewhere=locationType!=='local';
  let problem='';
  if(host==='[::]'||address.length&&address.every(part=>part===0))problem='监听地址不能直接用作调用地址，请为 APP_URL 填写调用方可访问的 HTTPS 根地址。';
  else if(other)problem='应用入口与 Worker 或手机入口重合，请核对是否已单独发布应用接口，再交付地址。';
  else if(elsewhere&&pool.demo)problem='演示服务仅限本机，请勿转发到其他平台。';
  else if(elsewhere&&(!pool.appUrl||loopback||url.protocol!=='https:'))
    problem=(locationType==='container'?'容器里的 localhost 和 127.0.0.1 通常指向容器自身。':'回环地址只能从调度主机本机使用。')+
      '请先发布独立 HTTPS 应用入口并设置 APP_URL，勿填写管理端或 Worker 地址。';
  else if(locationType==='cloud'&&privateHost)problem='当前地址仅适合内部网络。云端调用方需要可达的专用入口，已建立私网互通时请选择「局域网或专网」。';
  const hint=problem||(loopback?'仅供调度主机本机进程使用，手机、其他 Mac 和独立容器需另设应用入口。':
    '请在调用方核对 DNS、路由和证书信任，内部 CA 需在实际运行请求的环境中配置信任。');
  return {origin,loopback,problem,hint};
}

function pendingTickets(){
  if(!isAdmin())return '';
  const counts=enrollmentSummary(pool);
  if(!counts)return `<section class="panel inset ticketList"><h2>接入待办</h2>
    <p role="status">暂时无法核对接入状态，请刷新后再试。</p></section>`;
  if(!counts.all)return '';
  const filters={all:'全部待办',claimed:'等首次心跳',active:'有效接入码',expired:'已过期'};
  const sample=pool.enrollments.slice(0,3);
  const compact=counts.all>sample.length;
  const preview=t=>`<div class="ticketSample"><strong>${esc(t.id)}</strong>
    <span>${t.claimed?'等首次心跳':t.expiresAt<=pool.now?'已过期':'待登记'}</span></div>`;
  const detail=t=>`<div class="entry"><div><strong>${esc(t.id)}</strong><p>${t.claimed?
    '已注册，等待第一条心跳。请检查执行机窗口是否仍在运行。':
    t.expiresAt<=pool.now?'接入码已过期':'接入码有效至 '+date(t.expiresAt)}</p></div>
    ${t.claimed?
      `<button type="button" class="simple" data-action="clearTicket" data-id="${esc(t.id)}" data-registration="${esc(t.registrationId)}">撤销未上线登记</button>`:
      `<button type="button" class="simple" data-action="clearTicket" data-id="${esc(t.id)}" data-invite="${esc(t.inviteId)}">撤销接入码</button>`}</div>`;
  return `<section class="panel inset ticketList" aria-labelledby="ticketTitle">
    <div class="tools"><h2 id="ticketTitle">接入待办</h2>${action('firstConnect','','签发接入码')}</div>
    <div class="ticketCounts" role="group" aria-label="按接入状态查看设备">
      ${Object.entries(filters).map(([key,label])=>`<button type="button" data-action="pendingEnrollments"
        data-id="${key}" aria-label="查看${label}，${counts[key]} 台">
        <strong>${counts[key]}</strong><span>${label}</span></button>`).join('')}
    </div>
    ${counts.soon?`<button type="button" class="ticketSoon" data-action="pendingEnrollments" data-id="soon">
      ${icon('clock')}<span>${counts.soon} 个接入码将在 5 分钟内到期</span>${icon('next')}</button>`:''}
    ${compact?'<p>点数字查看对应设备。这里按 ID 显示前 3 台。</p>':''}
    ${sample.map(compact?preview:detail).join('')}
  </section>`;
}

function welcome(missing=0){
  return `<section class="capacity welcome">
    <h2>${missing?'等待设备报到':'接入第一台 Mac'}</h2>
    <p>${missing?'已有 '+missing+' 台 Mac 登记，尚未收到心跳。请在原机检查 Worker 进程、入口地址和网络。':'调度器已就绪。为每台 Mac 安装一个 Worker，就可以在这里管理多个 OpenClaw 智能体。'}</p>
    ${missing?'<a id="cnFirst" href="#connections/?state=missing">查看未报到设备 '+icon('next')+'</a>':''}
    ${button('firstConnect','','接入设备 '+icon('next'))}
  </section>
  ${pendingTickets()}
  <section class="panel inset firstSteps"><h2>从设备接入到第一次调用</h2>
    <ol><li><strong>确认接入地址</strong><p>先核对目标 Mac 能访问的调度器地址，再为它设置名称和唯一的节点 ID。</p>
      ${pool.workerUrl?`<code>${esc(pool.workerUrl)}</code>`:'<p>请先确认部署方式并配置 Worker 的 HTTPS 入口。</p>'}
      <div class="firstLinks">${action('endpoints','','查看接入地址')}<a href="#nodes">调度端体检</a></div>
    </li><li><strong>在目标 Mac 登记</strong><p>准备 Node.js 24.2+ 和 OpenClaw。将 Worker 包解压至 <code>~/ClawPool/节点ID/</code>，双击「执行机控制台.command」。核对接入配置，预检通过后单独输入接入码。</p>
      <a href="#connections">接入诊断 ${icon('next')}</a></li>
    <li><strong>勾选接单设置</strong><p>默认使用「连接后勾选」。等这台 Mac 上报清单，在「接入配置」选择智能体和共享并发。确认前不会派单。</p>
      <a href="#nodes">查看节点 ${icon('next')}</a></li>
    <li><strong>试单后开放能力</strong><p>回到概览，点击「准备测试任务」。核对设备、智能体和返回结果，再按需为外部平台授权。</p>
      <a href="#apps">了解应用接入 ${icon('next')}</a></li></ol>
  </section>`;
}

// A Mac may have registered correctly but still be waiting for an explicit
// selection. Keep this step visible even after another node passed a trial.
function setupGuidance(){
  if(!showEnrollment())return '';
  const pending=pool.nodes.filter(n=>n.setupPending);
  if(!pending.length)return '';
  const n=pending.find(n=>!setupIssue(n))||pending.find(n=>n.online)||pending[0];
  const issue=setupIssue(n),id=encodeURIComponent(n.id);
  const detail=issue||('已发现 '+n.machine.agents.length+' 个智能体。请选择接单成员和整机共享并发，确认前这台 Mac 不会接单。');
  return `<section class="panel guidance" id="firstSetup">${icon('server')}
    <div><strong>${pending.length} 台 Mac 待勾选接单设置</strong>
      <p>${esc(agentWithId(n.name,n.id))} · ${esc(detail)}</p></div>
    ${issue?`<a href="#connections/${id}">接入诊断</a>`:''}
    <a href="#nodes/${id}/enrollment">${issue?'查看接入配置':'勾选接单设置'} ${icon('next')}</a></section>`;
}

function onboarding(){
  if (!isAdmin()) return '';
  const setup=setupGuidance();
  const ready=pool.nodes.find(n=>hasAgent(n)&&nodeFilter.free(n)>0);
  const busy=!ready&&pool.nodes.some(n=>nodeFilter.capacity(n).state==='busy');
  const verified=pool.evidence?.successes?.length || pool.counts?.succeeded;
  let prompt='';
  if (!verified && (!setup||ready)) {
    const headline=ready?'验证第一条任务':busy?'等待空闲并发':'检查执行机连接';
    const detail=ready?`${agentWithId(ready.name,ready.id)} 已可接单。先让智能体仅回复一段文字，核对执行结果。`:
      busy?'当前没有空闲位置。请先查看整机与智能体并发，再安排测试。':'请检查节点心跳、Gateway 状态、本机智能体授权和接单策略。';
    prompt=`<section class="panel guidance">${tickMark(!!ready)}<div><strong>${headline}</strong><p>${esc(detail)}</p></div>
      ${ready?button('firstJob',ready.id,'准备测试任务'):busy?'<a href="#connections/?state=capacity">接单诊断</a>':'<a href="#nodes">检查节点</a>'}</section>`;
  } else if (!setup && !pool.apps?.length) {
    prompt=`<section class="panel guidance">${icon('plug')}<div><strong>让其他 Agent 平台使用这些 Mac</strong>
      <p>为每个平台分配独立令牌，选择允许它使用的智能体、设备和技能。</p></div><a href="#apps">应用接入 ${icon('next')}</a></section>`;
  }
  return setup+prompt+pendingTickets();
}

function guidedJob(id){
  const node=findNode(id);
  if (!isAdmin()||!node||!hasAgent(node)||!$('#warning').hidden)return toast('请先核对设备状态和连接');
  if (submitting||!receipts.mayCompose())return;
  if ($('#enroll').open) $('#enroll').close();
  if(!compose())return;
  form.dataset.guided='1';
  form.elements.pin.value=node.id;
  form.elements.agent.value='';
  form.elements.prompt.value='仅回复「ClawPool 联调成功」，不要调用任何工具、读写文件或发送外部消息。';
  startFirstAgent(node);
  routeSuggestions();availability();
  $('#firstAgent').focus();
}

// The live queue uses /state. Explicit searches and older pages are snapshots.
// Keep the controls outside the polling region so typing and IME composition survive refreshes.
let jobHistory=null, historyRequest=null, historyFailure=null;
const jobScope=()=>pool&&page==='jobs'&&isAdmin()&&$('#jobAppScope')?.dataset.app||'';
const maySearchJobs=()=>pool && page==='jobs' && (canOperate() || role()==='employee');
function resetHistory(){
  jobHistory=historyRequest=historyFailure=null;
  if(!pool) configureJobSearch();
}

function configureJobSearch(){
  const search=$('#search'),filters=$('#filters');
  const enabled=maySearchJobs();
  const readOnly=!!pool && page==='jobs' && role()==='viewer';
  filters.classList.toggle('jobSearch',!!enabled);
  for(const el of filters.querySelectorAll('[data-job-filter]')) el.remove();
  for(const attr of ['maxlength','enterkeyhint','aria-describedby','spellcheck'])search.removeAttribute(attr);
  search.setAttribute('aria-label','搜索');
  search.oninput=render;
  search.onkeydown=null;
  if(readOnly){
    search.placeholder='仅筛选本页 ID、智能体或节点';
    search.setAttribute('aria-label',search.placeholder);
  }
  if(!enabled) return;
  search.placeholder=canOperate()?'任务 ID、指令摘要、岗位、节点或应用':'任务 ID、指令摘要、岗位或智能体';
  search.setAttribute('aria-label','搜索任务');
  search.setAttribute('aria-describedby','jobSearchHint');
  search.setAttribute('enterkeyhint','search');
  search.spellcheck=false;
  search.maxLength=120;
  const scope=canOperate()?'可按岗位、节点、技能或来源应用查找。':'只能搜索自己的任务。';
  filters.insertAdjacentHTML('beforeend',`
    <button type="button" data-job-filter class="primary" id="searchHistory">搜索历史</button>
    <button type="button" data-job-filter class="simple" id="clearHistory">重置</button>
    <div data-job-filter id="jobSearchHint">
      ${isAdmin()?'<label class="tick"><input id="requestLookup" type="checkbox">精确查原请求号</label>':''}
      <span id="jobSearchHelp">${scope}指令仅检索前 320 个字符，执行结果不参与搜索。请勿输入敏感信息。</span>
      ${isAdmin()?'<div id="jobAppScope" hidden><span>仅看应用</span><strong></strong><button type="button" class="simple" id="jobClearApp">清除应用筛选</button></div>':''}
    </div>`);
  const mode=$('#requestLookup');
  if(mode){
    const initial=search.placeholder,hint=$('#jobSearchHelp'),normal=hint.textContent;
    mode.onchange=()=>{
      resetHistory();
      search.placeholder=mode.checked?'粘贴完整原请求号，区分大小写':initial;
      hint.textContent=mode.checked?(jobScope()?'只核对下方应用的完整请求号，区分大小写。':
        '仅查询应用任务。相同请求号可来自不同应用，请核对来源。'):normal;
      $('#searchHistory').textContent=mode.checked?'查询请求':'搜索历史';
      render();
    };
    $('#jobClearApp').onclick=()=>{
      setJobScope();
      mode.onchange();
      if(search.value.trim() || $('#status').value)openHistory('search');
    };
  }
  search.oninput=()=>{resetHistory();render();};
  search.onkeydown=event=>{
    if(event.isComposing || event.keyCode===229 || event.key!=='Enter') return;
    event.preventDefault();
    openHistory('search');
  };
  $('#searchHistory').onclick=()=>openHistory('search');
  $('#clearHistory').onclick=()=>openHistory('clear');
}

function setJobScope(app){
  const chip=$('#jobAppScope');
  if(!chip)return;
  chip.hidden=!app;
  chip.dataset.app=app?.id||'';
  chip.querySelector('strong').textContent=app?app.name+' · '+app.id:'';
}

function jobStatusChanged(){
  if(location.hash.startsWith('#jobs/')) history.replaceState(null,'','#jobs');
  const searched=(historyRequest || historyFailure || jobHistory)?.search;
  resetHistory();
  if((searched || jobScope()) && maySearchJobs()) return openHistory('search');
  render();
}

const requestLookupEnabled=()=>isAdmin()&&!!$('#requestLookup')?.checked;
const invalidRequestLookup=value=>requestLookupEnabled()&&!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(value.trim());
const invalidSearchText=(value,max)=>(!!activeToken&&value.includes(activeToken)) || value.length>max || /[\x00-\x1f\x7f]/.test(value) ||
  /\b(?:bearer\s+\S+|cp_[a-z0-9_-]{43})/i.test(value);
const invalidHistoryInput=value=>invalidSearchText(value,120);
const invalidJobSearch=value=>requestLookupEnabled()?
  (!!activeToken&&value.includes(activeToken))||/cp_[a-zA-Z0-9_-]{43}|[\x00-\x1f\x7f]/.test(value):
  invalidHistoryInput(value);
async function openHistory(direction){
  if(!maySearchJobs()) return;
  if(['latest','clear','review'].includes(direction)){
    resetHistory();
    setJobScope();
    $('#search').value='';
    if(requestLookupEnabled()){
      $('#requestLookup').checked=false;
      $('#requestLookup').onchange();
    }
    if(direction==='review') $('#status').value='review';
    if(direction==='clear') {
      $('#status').value='';
      if(location.hash.startsWith('#jobs/')) history.replaceState(null,'','#jobs');
    }
    render();
    window.scrollTo(0,0);
    return;
  }
  if(direction==='search' && (invalidJobSearch($('#search').value)||invalidRequestLookup($('#search').value))) return render();
  if(direction==='search') resetHistory();
  if(historyRequest) return;
  const previous=direction==='retryPage'?historyFailure:jobHistory;
  const search=direction==='search'||!!previous?.search;
  const trail=previous?.trail.slice()||[];
  if(direction==='older'){
    const cursor=previous?previous.nextBefore:pool.nextBefore;
    if(!cursor) return;
    trail.push(cursor);
  }
  if(direction==='newer') trail.pop();
  const q=direction==='search'?$('#search').value.trim():previous?.q||'';
  const status=$('#status').value;
  const query=new URLSearchParams({limit:'100'});
  if(trail.length) query.set('before',trail.at(-1));
  if(status) query.set('status',status);
  const exact=direction==='search'?requestLookupEnabled():previous?.exact;
  if(jobScope())query.set('appId',jobScope());
  if(q)query.set(exact?'appRequestId':'q',q);
  const ticket=historyRequest={search,trail,q,exact};
  historyFailure=null;
  render();
  try {
    const data=await request('jobs?'+query);
    if(historyRequest!==ticket || !maySearchJobs()) return;
    jobHistory={...ticket,...data,at:Date.now()};
    if(direction!=='reload') window.scrollTo(0,0);
  } catch {
    if(historyRequest!==ticket) return;
    historyFailure=ticket;
    jobHistory=null;
  } finally {
    if(historyRequest===ticket){historyRequest=null;render();}
  }
}

// Match only the fields searched by the API, with literal, ASCII-insensitive keywords.
const foldKeyword=value=>String(value??'').replace(/[A-Z]/g,ch=>ch.toLowerCase());
function quickJobMatch(job,keyword){
  const fields=[job.id,job.agent,job.prompt];
  if(canOperate()){
    fields.push(job.pin,job.tag,job.skill,job.appId,job.capability,actualNode(job),actualAgent(job));
  }
  return fields.some(value=>foldKeyword(value).includes(keyword));
}

function jobQueueView(){
  if(!maySearchJobs()) return jobTable(pool.jobs.filter(job=>
    statusMatch(job.status) && match(job.id,agentLabel(job),actualNode(job))));
  const status=$('#status').value;
  const control=(id,label)=>action('jobHistory',id,label);
  if(historyRequest) return '<div class="panel historyMessage" role="status">正在查询任务记录…</div>';
  if(historyFailure) return `<div class="panel historyMessage" role="alert">
    <p>无法加载任务记录。请检查网络或返回最新列表，再重新查询。</p>
    <div class="tools">${control('retryPage','重试查询')}${control('latest','返回最新')}</div></div>`;
  const keyword=foldKeyword($('#search').value.trim());
  const invalid=invalidJobSearch($('#search').value);
  $('#searchHistory').disabled=invalid||invalidRequestLookup($('#search').value);
  if(requestLookupEnabled()&&!jobHistory&&!invalid){
    const message=invalidRequestLookup($('#search').value)?'请输入 1 至 64 位完整请求号，以字母或数字开头，只支持字母、数字、短横线和下划线。':'点击「查询请求」查找所有状态下匹配的应用任务，也可按状态筛选。';
    return '<div class="panel historyMessage" role="status">'+message+'</div>';
  }
  if(invalid) return '<div class="panel historyMessage" role="alert">搜索词最多 120 个字符，请勿输入令牌或控制字符。</div>';
  const appId=jobScope();
  const filtered=(jobHistory?.jobs || pool.jobs).filter(j=>statusMatch(j.status)&&(!appId||j.appId===appId));
  const ids=new Set(filtered.map(j=>j.id));
  const supplemental=canOperate() && status==='review' && !jobHistory && !keyword
    ? (pool.reviewJobs||[]).filter(j=>!ids.has(j.id)&&(!appId||j.appId===appId)) : [];
  if(!jobHistory && (keyword||appId)){
    const preview=filtered.filter(j=>quickJobMatch(j,keyword));
    return `<div class="jobPaging" role="status">最近任务中匹配 ${preview.length} 条 · 点击「搜索历史」查找全部</div>`+
      (preview.length?jobTable(preview):empty('最近任务中没有匹配项。可查询更早的记录。'));
  }
  const matches=[...filtered,...supplemental];
  const table=jobHistory && !matches.length ? empty('本页没有匹配的任务，请调整关键词或状态。') : jobTable(matches);
  const hasOlder=jobHistory?jobHistory.nextBefore:pool.nextBefore && (!status || pool.counts[status]>matches.length);
  const review=pool.counts?.review||0;
  if(!hasOlder && !jobHistory && !review) return table;
  const newer=jobHistory && jobHistory.trail.length>(jobHistory.search?0:1);
  const tools=(status!=='review' && review && !jobHistory?.search?control('review','待核查 '+review):'') +
    (jobHistory?control('reload','刷新本页')+control('latest','返回最新'):'') +
    (newer?control('newer','较新一页'):'')+
    (hasOlder?control('older','较早一页'):'');
  const label=jobHistory?
    (jobHistory.search?(jobHistory.exact?'原请求号 · 第 ':'历史搜索 · 第 ')+(jobHistory.trail.length+1)+' 页':'历史快照')+
      ' · 本页 '+matches.length+' 条 · '+clock(jobHistory.at)+' 手动刷新':
    '实时列表'+(supplemental.length?' · 另含 '+supplemental.length+' 条最早待核查记录':'');
  const nav=`<div class="jobPaging"><span role="status">${label}</span><div class="tools">${tools}</div></div>`;
  return nav + table + (matches.length>12 && tools?nav:'');
}

function jobNote(j){
  const items=[];
  if(j.scheduleDueAt!=null)items.push('定时派单 · '+date(j.scheduleDueAt));
  if(page==='jobs' && jobHistory?.search){
    const byId=jobHistory.q && j.id.toLowerCase().includes(jobHistory.q.toLowerCase());
    items.push('ID '+(byId?j.id:j.id.slice(0,8)+'…'+j.id.slice(-4)));
  }
  if(canOperate()){
    if(j.resolution) items.push('已核查结案 · '+j.resolution.actor);
    if(j.retryBlocked) items.push(j.retryBlocked);
    if(j.appId) items.push('应用 '+j.appId+' / '+j.capability);
    if(isAdmin()&&j.appRequestId)items.push('原请求号 '+j.appRequestId);
    if(['queued','pending'].includes(j.status) && j.waitReason) items.push(j.waitReason);
  }
  return items.length ? `<small class="jobNote">${esc(items.join(' · '))}</small>` : '';
}

function serviceBar(){
  const {origin,loopback,problem}=applicationEntry();
  const matching=problem||(pool.appUrl&&!loopback?'请在外部平台保存应用专用令牌。':
    `${pool.appUrl?'当前为回环入口':'未配置 APP_URL'}。示例仅用于调度器本机直连 ${origin}。跨机调用须先配置应用专用 HTTPS 入口。`);
  return `<div class="integrationIntro">
    <div><h2>外部 Agent 如何使用 Mac</h2>
    <p>在平台上选择 MCP 或 HTTP，绑定一组经过授权的能力。${pool.demo?'演示仅供本机试用，请勿转发令牌或提交业务数据。':matching}</p>
    <div class="tools">
      ${pool.approvalDemo&&!appById('approval-lab')?button('approvalDemo','','演练应用审批','primary'):''}
      ${coverageEntry('Apps')}
      ${action('openGuide','','查看接入方式')}
      ${!problem&&(!loopback||localAppOrigin())?`<a href="${esc(origin)}/api/v1/openapi.json" target="_blank" rel="noopener noreferrer">通用 OpenAPI（未绑定） ${icon('next')}</a>`:''}</div></div>
    <div class="bridge" aria-label="应用通过 ClawPool 调用 Mac"><span>${icon('plug')}<small>第三方应用</small></span>
      <i></i><span><svg aria-hidden="true"><use href="#mark"/></svg><small>ClawPool</small></span><i></i>
      <span><svg aria-hidden="true"><use href="#mini"/></svg><small>Mac 节点</small></span></div>
  </div>`;
}

function approvalQueue(){
  const orders='<a id="aoGlobal" href="#appOrders">应用工单</a>';
  if (!pool.appApprovals.length) return `<div class="apInboxLink"><span>当前没有待审批请求</span>
    <div class="apTools">${orders}${approvalNoticesEntry()}${pool.apps.length?action('approvals','','审批中心'):''}</div></div>`;
  return `<section class="panel inset approvalQueue"><div class="apInboxLink"><h2>待审批请求 <small>${approvalCount()}</small></h2>
    <div class="apTools">${orders}${approvalNoticesEntry()}${button('approvals','','审批中心'+icon('next'))}</div></div>
    <p>按到期时间展示前 3 项。进入审批中心可查看全部请求，按原请求号精确查找。</p>
    <div class="appInbox" data-scroll-key="appInbox">${pool.appApprovals.slice(0,3).map(j=>`<div class="entry"><div>
      <strong>${esc((appById(j.appId)?.name||j.appId)+' / '+j.capability)}</strong>
      <p>${esc(j.appId)}${appById(j.appId)?.environment?' · '+esc(appEnvironments[appById(j.appId).environment]):''}</p>
      <p>原请求号　${esc(j.requestId)}　<span class="${j.expiresAt-pool.now<=600000?'apSoon':''}">${esc(clock(j.expiresAt))} 到期</span></p>
    </div>${button('appReview',j.id,'审核请求')}</div>`).join('')}</div></section>`;
}

// A capability's readiness describes Mac capacity only. Enforce neither a
// reservation nor a prediction here. Older snapshots contain only counts.
function appQuota(app){
  const {dailyLimit,maxActive,stats={},quota}=app;
  const valid=n=>Number.isSafeInteger(n)&&n>=0;
  if(![stats.today,stats.active,dailyLimit,maxActive].every(valid)||!dailyLimit||!maxActive)return null;
  const dailyRemaining=Math.max(0,dailyLimit-stats.today);
  const activeRemaining=Math.max(0,maxActive-stats.active);
  const blockers=[];
  if(!dailyRemaining)blockers.push('daily');
  if(!activeRemaining)blockers.push('active');
  const checkedAt=quota===undefined?pool.now:quota?.checkedAt;
  if(!valid(checkedAt)||checkedAt>=8640000000000000)return null;
  const dailyResetAt=(Math.floor(checkedAt/86400000)+1)*86400000;
  if(quota!==undefined&&(quota.dailyResetAt!==dailyResetAt||
    quota.dailyRemaining!==dailyRemaining||quota.activeRemaining!==activeRemaining||
    JSON.stringify(quota.blockers)!==JSON.stringify(blockers)))return null;
  return {dailyRemaining,activeRemaining,dailyResetAt,blockers};
}
function quotaHeadline(q){
  if(!q)return '额度待核对';
  if(!q.blockers.length)return '新请求有额度';
  return [!q.dailyRemaining&&'今日额度已用完',!q.activeRemaining&&'未完成任务已满'].filter(Boolean).join(' · ');
}
function quotaPanel(app,q){
  const status=appStatus(app),active=status==='active',allowed=active&&!app.submissionsPaused&&q&&!q.blockers.length;
  const headline=active?(app.submissionsPaused?'已暂停新单':quotaHeadline(q)):'令牌'+appStatusNames[status];
  const reset=q&&new Date(q.dailyResetAt).toISOString().slice(0,10)+' 00:00 UTC';
  const hints=[];
  if(app.submissionsPaused&&status!=='revoked')hints.push(active?'仍可核对回执和撤回未执行任务。已有任务继续处理。':'轮换令牌后仍会暂停新单。');
  if(!active)hints.push('请在控制台核对已有回执。');
  else if(!q)hints.push('请刷新后再核对额度，暂勿提交。');
  else{
    if(!q.dailyRemaining)hints.push('请等待每日额度重置。');
    if(!q.activeRemaining)hints.push('待审批、排队和执行中的任务共用上限，需等待名额释放。');
    if(!q.dailyRemaining&&app.expiresAt<=q.dailyResetAt)hints.push('当前令牌将在额度重置前或同时到期。');
  }
  return `<div class="aqPanel ${allowed?'':'aqWarn'}">
    <strong>${headline}</strong>
    ${active&&q?`<div class="aqNumbers"><span>今日剩余 <b>${appCount(q.dailyRemaining)}</b> 次</span>
      <span>未完成名额剩余 <b>${appCount(q.activeRemaining)}</b> 个</span></div>
      <small>每日重置　${esc(reset)}<br>本地时间　${esc(date(q.dailyResetAt))}</small>`:''}
    <small>${status==='revoked'?'令牌撤销':'令牌到期'}（本地）　${esc(date(app.revokedAt??app.expiresAt))}</small>
    ${hints.length?`<p>${hints.join('')}</p>`:''}
  </div>`;
}

function grantPreview(cap,app){
  return `<article class="routeRow"><div><strong>${esc(cap.id)}</strong>
      <span class="pill ${({ready:'online',busy:'queued',unavailable:'offline'})[cap.availability]}">
      <span class="dot"></span>设备${capStatusNames[cap.availability]||'待确认'}</span>
    <p>${esc(cap.description)}</p>${canOpen('apiCenter')?`<a href="#apiCenter/${esc(app.id)}/${esc(cap.id)}">${cap.form?'表单 v'+cap.form.version+(cap.form.stale?' · 待复核':cap.form.mode==='required'?' · 仅表单':' · 兼容文本'):'配置应用接口'} ↗</a>`:''}</div>
    <div><strong>${esc((cap.byRole?'角色 ':'智能体 ')+cap.agent)}</strong>
      <p>${esc(cap.nodes.join('、'))}</p>
      ${cap.skill?`<p>技能 ${esc(cap.skill)}</p>`:''}${cap.tag?`<p>标签 ${esc(cap.tag)}</p>`:''}</div>
    <div>${cap.approval?'逐次审批':'自动排队'}<p>${cap.desktop?'独占桌面 · ':''}${Number(cap.timeoutSec)} 秒超时</p>
      ${appStatus(app)==='active'?`<button type="button" class="simple" data-action="appPreflight"
        data-id="${esc(app.id)}" data-capability="${esc(cap.id)}">派单预检</button>`:''}
      <button type="button" class="simple" data-action="appLedger" data-id="${esc(app.id)}"
        data-capability="${esc(cap.id)}">能力月报</button></div>
  </article>`;
}

function appProfile(app){
  const stats=app.stats||{};
  const status=appStatus(app);
  const cost=Number.isFinite(stats.costUsd)?'$'+stats.costUsd.toFixed(4):'待核算';
  return `<section class="panel appProfile">
    ${expiryFilter($('#status').value)?`<a data-app-view class="exBack" href="${appHash('',$('#status').value)}">返回到期巡检</a>`:''}
    <div class="appIdentity">
      <div><h2>${esc(app.name)}</h2><p>${esc(app.id)}</p></div>
      <div class="tools">
        ${canOpen('apiCenter')?`<a class="apiLink" href="#apiCenter/${esc(app.id)}">${icon('controls')}API 管理</a>`:''}
        ${status==='active'?button('appConnect',app.id,'接入示例','primary'):''}
        ${status==='active'&&Number.isInteger(app.revision)?button('appEdit',app.id,'修改授权'):''}
        ${button('appClone',app.id,'复制授权')}
        ${status==='revoked'?'':button('appRotate',app.id,'轮换令牌')+button('appRevoke',app.id,'撤销','danger')}
      </div>
    </div>
    <div class="appLabels">
      <div><strong>${esc(appLabels(app).slice(0,2).join(' · '))}</strong>
        <span>负责人　${esc(app.ownerLabel||'未标注')}</span></div>
      ${status!=='revoked'&&Number.isSafeInteger(app.settingsVersion)?`<div class="tools">
        ${button('appSettings',app.id,'编辑资料')}
        ${status==='active'||!app.submissionsPaused?button('appIntake',app.id,app.submissionsPaused?'恢复新单':'暂停新单'):''}
      </div>`:''}
    </div>
    ${status==='active'?`<div class="abBinding">
      <div>${catalogStamp(app)}</div>
      <small>仅记录当前授权下的绑定清单查询。轮换令牌或修改授权后需重新查询。实际执行请查本应用工单。</small>
    </div>`:''}
    ${quotaPanel(app,appQuota(app))}
    <div class="grantMetrics">
      <div>今日提交（UTC）<strong>${appCount(stats.today)} / ${appCount(app.dailyLimit)}</strong><progress max="${app.dailyLimit}" value="${stats.today||0}"></progress></div>
      <div>未完成任务<strong>${appCount(stats.active)} / ${appCount(app.maxActive)}</strong></div>
      <div>累计成功 / 失败<strong>${appCount(stats.succeeded)} / ${appCount(stats.failed)}</strong></div>
      ${stats.uncertain?'<div>结果不明<strong>'+appCount(stats.uncertain)+'</strong></div>':''}
      <div>累计 Token<strong>${appCount(stats.tokens)}</strong></div>
      <div>预估费用<strong>${cost}</strong></div>
    </div>
    <div class="appTimeline">
      <span>最近使用　${app.lastUsedAt?date(app.lastUsedAt):'暂无记录'}</span>
      ${Number.isInteger(app.revision)?`<span>令牌版本 ${esc(app.tokenVersion)} · 授权版本 ${app.revision}　${action('appGrantHistory',app.id,'变更记录')}</span>`:''}
      <a id="aoApp" href="#appOrders/${encodeURIComponent(app.id)}">本应用工单</a>
      ${action('approvals',app.id,'本应用待审批')}
      <div class="appRecords">${action('appJobs',app.id,'查看任务')}${action('appLedger',app.id,'应用月报')}${button('appReceipts',app.id,icon('check')+'核对回执')}</div>
    </div>
    <div class="scopeTitle"><h3>授权能力 · ${app.capabilities.length}</h3><p>设备状态按智能体和技能匹配。提交新请求还需有效令牌和可用额度。</p></div>
    ${app.capabilities.map(cap=>grantPreview(cap,app)).join('')}
    ${status!=='active'?'<p class="notice">当前令牌不可用。能力列表仅用于核对授权记录。</p>':''}
    <p class="appHint">修改授权后，原令牌持有者立即获得新权限。接入不同平台或团队时，请复制授权并单独签发令牌。</p>
  </section>`;
}

function appsPage(){
  const filter=$('#status').value,expiry=expiryFilter(filter);
  const intro=expiry?'':serviceBar()+approvalQueue();
  if (!pool.apps.length&&!expiry) return intro+checklist([],filter)+`<section class="panel inset authorizeIntro">
    <h2>让外部平台完成一项具体工作</h2>
    <p>例如，允许市场部的 Agent 通过可用 Mac 上的 writer 撰写摘要。外部平台只需知道能力 ID，设备选择和并发限制由 ClawPool 管理。</p>
    <ol><li><strong>选择执行范围</strong><p>指定设备和智能体，可要求特定技能或独占桌面。</p></li>
      <li><strong>设置调用规则</strong><p>决定是否逐单审批，限制每日提交、未完成任务和令牌有效期。</p></li>
      <li><strong>接入并验证</strong><p>保存一次性显示的应用令牌，在外部平台查询能力并提交验证任务。</p></li></ol>
    ${pool.nodes.length?button('appCreate','','接入第一个应用','primary'):button('firstConnect','','先接入一台 Mac','primary')}
    </section>`;
  const items=pool.apps.filter(a=>match(a.name,a.id,...appLabels(a),...a.capabilities.flatMap(c=>[c.id,c.description,c.agent,c.tag,c.skill,...c.nodes]))).map(inspectApp);
  const summary=expiry?expiryBoard(items,filter):intro+checklist(items,filter);
  const rows=items.filter(({state,flags,band})=>expiry?(filter==='expiry'?band:band===filter):!filter||filter===state||flags.includes(filter));
  if(expiry||filter==='expiring')rows.sort((a,b)=>a.app.expiresAt-b.app.expiresAt||a.app.id.localeCompare(b.app.id));
  if(!rows.length)return summary+empty(expiry&&!$('#search').value?'当前时间范围内没有需要处理的令牌。':'没有匹配的应用。请更换关键词或清除状态筛选。');
  // A bookmarked link or the return link from an order must never substitute
  // the first application if the requested item is missing or filtered out.
  const current=appRoute(),selectedId=current?(current.id||(!expiry&&rows[0].app.id)):'';
  const selectedItem=rows.find(({app})=>app.id===selectedId)?.app;
  const cards=rows.map(({app:a,state,quota:q,flags,band})=>{
    const deadline=band==='lapsed'?'已过期':band==='urgent'?'即将到期':'7 天内到期';
    return `<a data-app-view href="${appHash(a.id,filter)}" ${a.id===selectedItem?.id?'aria-current="true"':''}>
      <span>${esc(a.name)}</span><small${expiry?' data-due="'+band+'"':''}>${expiry?deadline:'令牌'+appStatusNames[state]}</small>
      <p>${esc(a.id)} · ${a.capabilities.length} 项能力</p>
      ${a.environment||a.platform||a.ownerLabel?`<p>${esc(appLabels(a).join(' · '))}</p>`:''}
      ${flags.includes('paused')?'<p class="appPaused">已暂停新单</p>':''}
      ${expiry?`<p class="exTime">${esc(date(a.expiresAt))} 到期</p>`:state==='active'?`<small class="aqFlag ${q&&!q.blockers.length?'':'aqWarn'}">${a.submissionsPaused?'仅保留已有任务':quotaHeadline(q)}</small>
        <p class="abFacts">${catalogRead(a)?'已读绑定清单':'未读绑定清单'}${flags.includes('expiring')?' · '+esc(date(a.expiresAt))+' 到期':''}
        ${flags.includes('waiting')?' · 无能力可接单':''}</p>`:''}</a>`;
  }).join('');
  const overview=expiry&&current&&!current.id;
  return summary+`<div class="appSplit${overview?' exOverview':''}">
    <section class="panel appList"><h2>已接入应用 <small>${rows.length}</small></h2>
      <div data-scroll-key="apps-${filter}">${cards}</div></section>
    ${overview?'':selectedItem?appProfile(selectedItem):`<section class="panel inset abMissing" role="status">
      <h2>未选中应用</h2><p>当前链接中的应用不存在或不在筛选范围。请从列表选择应用，或<a href="#apps">返回全部应用</a>。</p>
    </section>`}
  </div>`;
}

function syncAppNavigation(){
  $('#contextAction').innerHTML=pool.nodes.length?icon('plug')+'接入应用':icon('server')+'接入设备';
  for(const link of document.querySelectorAll('#content a[data-app-view]')){
    link.onclick=event=>{
      if(event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
      event.preventDefault();
      if(!pool||!isAdmin()||page!=='apps'||!link.isConnected||!$('#warning').hidden)return;
      history.replaceState(appMarker(location.hash),'',location.hash);
      if(location.hash!==link.hash)history.pushState(appMarker(link.hash),'',link.hash);
      route();
    };
  }
  for(const control of document.querySelectorAll('[data-app-check]')){
    control.onclick=()=>{
      if(!pool||!isAdmin()||page!=='apps'||!control.isConnected||!$('#warning').hidden)return;
      const key=control.dataset.appCheck;
      $('#status').value=$('#status').value===key?'':key;
      filterApps();
      document.querySelector('[data-app-check="'+key+'"]')?.focus({preventScroll:true});
    };
  }
}

// Keep in sync with lib/protocol.mjs.
function validSkillName(value) {
  return typeof value==='string' && value.length<=100 &&
    /^[A-Za-z0-9\p{Unified_Ideograph}][A-Za-z0-9\p{Unified_Ideograph}_.-]*$/u.test(value) &&
    !value.includes('..') && !['constructor','prototype','__proto__'].includes(value.toLowerCase());
}
const portalId=/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const numberControl=(text,name,initial,max,min=1)=>`<label>${text}<input required type="number" min="${min}" max="${max}" name="${name}" value="${Number(initial)}"></label>`;
const pickedNodes=box=>Array.from(box.querySelectorAll('[name=node]:checked'),i=>i.value);
const capField=(box,key)=>box.querySelector('[name='+key+']');
function capValues(box){
  const get=k=>capField(box,k).value.trim();
  return {id:get('capId'),description:get('description').replace(/[\r\n\t]+/g,' '),agent:get('routeTarget'),byRole:get('routeType')==='role',
    nodes:pickedNodes(box),tag:get('tag'),skill:get('skill'),desktop:capField(box,'desktop').checked,
    approval:capField(box,'approval').checked,timeoutSec:Number(get('timeoutSec'))};
}

function grantCandidates(config){
  return config.nodes.map(findNode).filter(Boolean).flatMap(n=>n.agents.flatMap(id=>{
    const a=machineAgent(n,id);
    if ((config.tag && !n.tags.includes(config.tag)) ||
      (config.byRole ? !a?.policy?.roles.includes(config.agent) : id!==config.agent)) return [];
    return [{node:n,id,skills:listReadySkills(n,id)}];
  }));
}

function updateCap(box,source=''){
  const target=capField(box,'routeTarget');
  const role=capField(box,'routeType').value==='role';
  const nodes=pickedNodes(box).map(findNode).filter(Boolean);
  const targets=grantTargets(nodes,role),possible=[...targets.keys()].sort();
  grantOptions(box,'routeTarget',possible,id=>{
    const {names,hosts}=targets.get(id);
    return (names.size>1?id+'（各机名称不同）':[...names][0])+' · '+hosts.size+' 台';
  });
  grantOptions(box,'tag',list(nodes,'tags'));
  const title=role?'岗位 ID':'智能体 ID';
  box.querySelector('label[for='+target.id+']').textContent=title;
  box.querySelector('[data-choose=routeTarget]').setAttribute('aria-label','从已识别项选择'+title);
  if(source==='routeType'||(!target.value&&(source==='node'||!source)))
    target.value=possible.length===1?possible[0]:'';
  const approval=capField(box,'approval');
  approval.disabled=capField(box,'desktop').checked;
  if (approval.disabled) approval.checked=true;
  box.querySelector('[data-approval-hint]').textContent=approval.disabled?'独占桌面必须逐次审批。':
    approval.checked?'':'允许提交时，外部任务可直接排队。请核对智能体的工具和数据访问权限。';
  const cap=capValues(box);
  const agents=grantCandidates(cap);
  grantOptions(box,'skill',[...new Set(agents.flatMap(a=>a.skills))].sort());
  grantCoverage(box,cap,targets,agents);
}

let capSerial=0;
function labelCaps(){
  const caps=Array.from($('#grantEditor').children);
  caps.forEach((box,i)=>{
    box.querySelector('h3').textContent='能力 '+(i+1);
    box.querySelector('[data-action=capRemove]').hidden=caps.length===1;
    box.querySelector('[data-copy-scope]').hidden=caps.length>=32;
  });
  $('#fields [data-action=capAdd]').hidden=caps.length>=32;
  $('#fields [data-cap-count]').textContent='共 '+caps.length+' 项能力，上限 32 项';
}
function addCap(initial={},preserve=false){
  if ($('#grantEditor').children.length>=32) return;
  const box=document.createElement('section');
  box.className='grantEntry';
  const serial=++capSerial;
  const chosen=initial.nodes??(pool.nodes.length===1?[pool.nodes[0].id]:[]);
  const directory=grantDirectory();
  const checkNodes=pool.nodes.map(n=>{
    const department=directory.department(n);
    const terms=[n.id,n.name,department,n.group,...n.tags,nodeAgentList(n,n.agents)].join(' ').toLowerCase();
    return `<label class="tick" data-search="${esc(terms)}">
      <input type="checkbox" name="node" value="${esc(n.id)}" ${chosen.includes(n.id)?'checked':''}>
      <span>${esc(agentWithId(n.name,n.id))}<small>${esc(department)} · ${n.setupPending?'待设置接单范围':n.agents.length+' 个接单成员'}</small></span>
      ${pill(nodeStatus(n))}</label>`;
  }).join('');
  const missing=chosen.filter(id=>!findNode(id));
  box.innerHTML=`<div class="tools"><h3></h3><button type="button" class="simple" data-copy-scope>复用派单范围</button>${action('capRemove','','移除')}</div>
    <label>公开能力 ID<input name="capId" required value="${esc(initial.id||'')}" placeholder="如 summarize" maxlength="64" autocomplete="off" autocapitalize="none" spellcheck="false"></label>
    <label>给外部平台的能力说明<textarea name="description" required rows="2" maxlength="240" placeholder="如 将用户提供的公开资料整理成简报，返回中文文本">\n${esc(initial.description||'')}</textarea></label>
    <div class="agMacs">
      <div class="agFilter" ${pool.nodes.length>3?'':'hidden'}>
        <input type="search" maxlength="120" data-mac-search autocomplete="off" autocapitalize="none" spellcheck="false"
          placeholder="设备、部门、标签或智能体" aria-label="按设备、部门、资源池、标签或智能体筛选 Mac">
        <button type="button" data-mac-checked aria-pressed="false">只看已选</button>
        <button type="button" data-mac-clear class="simple">重置筛选</button>
      </div>
      <fieldset class="picks"><legend>允许执行的 Mac</legend>${checkNodes}
      ${preserve?missing.map(id=>`<label class="tick agMissing"><input type="checkbox" name="node" value="${esc(id)}" checked>
        <span>${esc(id)} · 设备已不在列表，请核对后取消勾选</span></label>`).join(''):''}
        <p data-mac-none hidden>暂无匹配设备，请调整筛选条件。</p>
      </fieldset>
      <small data-mac-count role="status"></small>
    </div>
    ${missing.length&&!preserve?`<p class="notice">已移除不存在的节点 ${esc(missing.join('、'))}，请核对新授权。</p>`:''}
    <div class="pair">
      <label>派单方式<select name="routeType"><option value="agent">指定智能体</option><option value="role">按岗位自动分配</option></select></label>
      ${grantChoice(serial,'routeTarget','智能体 ID',initial.agent,64,true)}</div>
    <div class="pair">
      ${grantChoice(serial,'skill','所需技能',initial.skill,100)}
      ${grantChoice(serial,'tag','设备标签',initial.tag,64)}
    </div>
    <p data-mac-scope class="agNotice" hidden></p>
    <details data-mac-matches hidden><summary></summary><ul></ul></details>
    <div class="pfPrompt"><p data-readiness aria-live="polite"></p>${button('capPreflight','','派单预检')}</div>
    <div class="pair">
      ${numberControl('超时秒数','timeoutSec',initial.timeoutSec||300,3600,30)}
      <div class="grantChecks"><label class="tick"><input type="checkbox" name="desktop" ${initial.desktop?'checked':''}>独占桌面</label>
      <label class="tick"><input type="checkbox" name="approval" ${preserve&&initial.approval===false?'':'checked'}>管理员逐次审批</label></div>
    </div>
    <p data-approval-hint role="status"></p>`;
  $('#grantEditor').append(box);
  capField(box,'routeType').value=initial.byRole?'role':'agent';
  grantNodeFilter(box);
  updateCap(box);
  box.oninput=e=>{
    if(['node','routeTarget','routeType','skill','tag','desktop','approval'].includes(e.target.name))
      updateCap(box,e.target.name);
  };
  for(const select of box.querySelectorAll('[data-choose]'))select.onchange=()=>{
    const input=capField(box,select.dataset.choose);
    input.value=select.value;
    select.selectedIndex=0;
    updateCap(box,input.name);
  };
  box.querySelector('[data-copy-scope]').onclick=()=>{
    const {nodes,agent,byRole,tag,skill,desktop,timeoutSec}=capValues(box);
    const copy=addCap({nodes,agent,byRole,tag,skill,desktop,timeoutSec});
    if(copy)capField(copy,'capId').focus();
  };
  labelCaps();
  return box;
}

function checkedCapabilities(requireMatch,previous=[]){
  const boxes=Array.from($('#grantEditor').children),capabilities=boxes.map(capValues);
  const seen=new Map();
  for (const [i,c] of capabilities.entries()) {
    const box=boxes[i],key=c.id.toLowerCase(),original=previous.find(p=>p.id===c.id);
    function fail(field,message){
      if(field==='node')box.querySelector('[data-mac-clear]').click();
      const item=field==='node'?box.querySelector('.agMissing input:checked')||capField(box,'node'):capField(box,field);
      item?.focus();
      throw Error('能力 '+(i+1)+' · '+message);
    }
    if(!portalId.test(c.id)||!original&&(!boundAppId(c.id)||invalidHistoryInput(c.id)))
      fail('capId','ID 无效，请使用英文字母、数字、下划线或短横线，避免保留名称或凭据');
    if(seen.has(key))fail('capId','与能力 '+seen.get(key)+' 的 ID 重复，大小写视为相同');
    if(!c.description)fail('description','请填写给外部平台的说明');
    if(c.description!==original?.description&&(invalidSearchText(c.description,240)||aoSecret.test(c.description)))
      fail('description','请从公开说明中删除凭据或无效字符');
    const issue=grantRouteIssue(c);
    if(issue)fail(...issue);
    if(requireMatch&&!grantCandidates(c).some(a=>!c.skill||a.skills.includes(c.skill)))
      fail(c.skill?'skill':c.tag?'tag':'routeTarget','范围内没有匹配的智能体，请核对授权、设备标签和技能');
    seen.set(key,i+1);
  }
  return capabilities;
}

function appEditor(source){
  if (!isAdmin()) return;
  if (!pool.nodes.length) return $('#addDevice').click();
  const clone=source?.capabilities ? source : null;
  edit(clone?'复制应用授权':'接入应用',`<p>每个外部平台单独签发令牌。公开的能力 ID 和说明会发给调用方，避免填写内部地址、密钥或客户信息。</p>
    ${clone?`<p class="notice">来源 · ${esc(clone.name)}（${esc(clone.id)}）。仅复制能力与额度，新应用默认逐次审批。业务表单不会复制，请先核对设备和有效期，再到 API 管理设置表单。原应用状态不变。</p>`:''}
    <div class="pair"><label>应用名称<input required name="name" maxlength="64" placeholder="如 业务自动化平台"></label>
    <label>应用 ID<input required name="id" maxlength="64" placeholder="如 biz-flow" autocomplete="off" autocapitalize="none" spellcheck="false"></label></div>
    <p>应用 ID 签发后不可更改或复用。各项 ID 由英文字母、数字、下划线和短横线组成，首位为字母或数字。</p>
    ${applicationSettingsFields()}
    <div class="limitsGrid">
      ${numberControl('每日提交上限','dailyLimit',clone?.dailyLimit||100,100000)}
      ${numberControl('未完成任务上限','maxActive',clone?.maxActive||5,1000)}
      ${numberControl('有效天数','days',30,365)}
    </div>
    <p>每日额度在 UTC 零点重置。未完成任务包含待批、排队和执行中的请求。</p>
    <div id="grantEditor"></div>
    <div class="agLine"><small data-cap-count role="status"></small>${button('capAdd','',icon('add')+'添加一项能力')}</div>
    <p class="notice">匹配技能只影响调度。请使用工具和数据访问范围受限的专用智能体。独占桌面的请求必须逐次审批。</p>`,
    '签发应用令牌',async d=>{
      const id=d.get('id').trim(), name=d.get('name').trim();
      if (!name || invalidSearchText(name,64) || aoSecret.test(name) || !boundAppId(id) || invalidHistoryInput(id))
        throw Error('请填写应用名称与有效应用 ID，请勿使用凭据或保留名称');
      if (pool.apps.some(a=>a.id.toLowerCase()===id.toLowerCase())) throw Error('应用 ID 已被使用，请换一个');
      const settings=newApplicationSettings(d);
      const capabilities=checkedCapabilities(true);
      const direct=capabilities.filter(c=>!c.approval).map(c=>c.id);
      const when=settings.submissionsPaused?'当前暂停新单，恢复后':'';
      if(direct.length && !confirm(`${when}以下能力允许外部任务无需逐次审批直接排队。请确认已限制智能体权限并核对用途。\n${direct.join('、')}\n确认签发吗？`)) throw Error('已取消签发');
      const input={id,name,...settings,dailyLimit:Number(d.get('dailyLimit')),maxActive:Number(d.get('maxActive')),days:Number(d.get('days')),capabilities};
      const submittingForm=editHandler;
      const fields=$('#fields'),ticket=personalTokenTicket();
      fields.inert=true;
      let result;
      try{
        result=await request('apps',input);
      }catch(error){
        if(error.status>=400&&error.status<500&&error.status!==408)throw error;
      }finally{fields.inert=false;}
      if(!editor.open||editHandler!==submittingForm)return;
      if(!canRevealApplicationKey(ticket)||result?.id!==id||typeof result.token!=='string'||!/^cp_[a-zA-Z0-9_-]{43}$/.test(result.token)){
        info('请核对签发结果',`<p role="alert">未能安全显示 ${esc(id)} 的令牌，应用可能已创建。系统不会自动重发。</p>
          <p>请关闭窗口，刷新应用列表并按完整 ID 查找。若已签发且身份和授权均正确，请轮换令牌。若暂未找到，请稍后再次核对。</p>`);
        return;
      }
      showAppKey(input,result);
    });
  if(clone?.capabilities.some(c=>c.form))editForm.elements.submissionsPaused.checked=true;
  for(const cap of clone?.capabilities||[{}]) addCap(cap);
  editForm.elements.name.focus();
}

function applicationSettingsFields(app){
  const choices=(values,selected)=>Object.entries(values).map(([key,label])=>
    `<option value="${esc(key)}" ${key===(selected||'')?'selected':''}>${esc(label)}</option>`).join('');
  return `<div class="appFormLabels">
    <div class="pair"><label>调用平台<select name="platform">${choices(appPlatforms,app?.platform)}</select></label>
      <label>使用环境<select name="environment">${choices(appEnvironments,app?.environment)}</select></label></div>
    <label>负责人或团队（可选）<input name="ownerLabel" maxlength="64" autocomplete="off"
      placeholder="如 销售运营组" value="${esc(app?.ownerLabel||'')}"></label>
    <small>仅供管理员检索和交接，不会更改权限或发送通知。不同环境请分别签发令牌。</small>
    ${app?'':`<label class="tick"><input type="checkbox" name="submissionsPaused">签发后先暂停新单</label>
      <small>可先让调用方查询能力清单，核对后由管理员恢复新单。</small>`}
  </div>`;
}
function newApplicationSettings(d){
  const ownerLabel=d.get('ownerLabel').trim();
  if(invalidSearchText(ownerLabel,64)||aoSecret.test(ownerLabel))throw Error('请核对负责人或团队名称，勿填密钥。');
  return {platform:d.get('platform'),environment:d.get('environment'),ownerLabel,submissionsPaused:d.has('submissionsPaused')};
}
function applicationIdentity(app){
  return `<p class="appIdentityLine"><strong>${esc(app.name)} · ${esc(app.id)}</strong><br>${esc(appLabels(app).join(' · '))}</p>`;
}
function manageApplication(app,intake){
  if(page!=='apps'||!isAdmin()||!$('#warning').hidden||app.revokedAt!=null||!Number.isSafeInteger(app.settingsVersion))return;
  const paused=!app.submissionsPaused;
  const title=intake?(paused?'暂停新单':'恢复新单'):'编辑应用资料';
  const direct=app.capabilities.filter(c=>!c.approval).map(c=>c.id);
  const impact=paused?
    '暂停后仍能查询和撤回已有请求。已受理的待审批、排队和运行中任务继续处理。若需收回读取权限，请撤销应用。':
    '恢复后，持有当前令牌的调用方可立即按已有授权提交新任务。此前被拒绝的请求不会自动补发。';
  edit(title,applicationIdentity(app)+(intake?`
    <p class="notice">${impact}</p>
    <p>未完成 ${appCount(app.stats?.active)} 项 · 每日上限 ${appCount(app.dailyLimit)} · 未完成上限 ${appCount(app.maxActive)}</p>
    ${!paused?`<p>无需审批即可排队的能力　${esc(direct.join('、')||'无')}</p>
      <p>${catalogRead(app)?'当前令牌已读绑定清单。':'尚未记录当前令牌读取绑定清单，请先与调用方核对。'}</p>`:''}
    <label>输入应用 ID 确认${title}<input name="confirm" required autocomplete="off" autocapitalize="off" spellcheck="false"></label>`:
    `<label>应用名称<input name="name" value="${esc(app.name)}" required maxlength="64"></label>
     ${applicationSettingsFields(app)}<p>应用 ID、令牌、能力和新单开关保持不变。</p>`),
    intake?'确认'+title:'保存资料',async d=>{
      const versions=reviewedAppVersions(app);
      const data={...versions,confirmId:app.id};
      if(intake){
        if(d.get('confirm')!==app.id)throw Error('请输入区分大小写的完整应用 ID');
        data.submissionsPaused=paused;
      }else{
        const name=d.get('name').trim();
        if(!name||invalidSearchText(name,64)||aoSecret.test(name))throw Error('请核对应用名称，勿填密钥。');
        const {platform,environment,ownerLabel}=newApplicationSettings(d);
        const fields={name,platform,environment,ownerLabel};
        if(Object.keys(fields).every(k=>app[k]===fields[k]))throw Error('应用资料没有变化');
        Object.assign(data,fields);
      }
      const form=editHandler;
      let result;
      try{result=await request(appEndpoint(app.id,'settings'),data);}
      catch(e){if(e.status>=400&&e.status<500&&e.status!==408)throw e;}
      if(!editor.open||editHandler!==form)return;
      if(result?.id!==app.id||result.settingsVersion!==app.settingsVersion+1||
          result.action!==(intake?(paused?'pause':'resume'):'profile')){
        info('请核对应用设置',applicationIdentity(app)+'<p role="alert">未确认保存结果。请刷新应用详情并核对审计记录，系统不会重发。</p>');
        return;
      }
      if(intake||$('#search').value||$('#status').value){
        $('#search').value=$('#status').value='';
        history.replaceState(null,'',appHash(app.id,''));
      }
      return intake?(paused?'已暂停新单，已有任务继续处理':'已恢复新单'):'已保存应用资料';
    });
}
function canRevealApplicationKey(ticket){
  return ticket.visible&&!document.hidden&&ticket.epoch===personalTokenEpoch&&pool&&isAdmin()&&
    pool.user.id===ticket.owner&&activeToken===sessionStorage.getItem(tokenKey);
}
function showAppKey(app,result){
  const expires=result.expiresAt?date(result.expiresAt):'请核对有效期';
  info('保存应用令牌',`<p>${esc(app.name)} · ${esc(app.id)}　有效至 ${esc(expires)}</p>
    <p class="notice">令牌只显示这一次。请先复制，切到其他标签页或后台时会清除显示。请保存到平台密钥管理器，避免截图、明文配置和发送到对话。丢失后请轮换。</p>
    ${app.submissionsPaused?'<p>新单已暂停。可先查询绑定清单，核对后再恢复新单。</p>':''}
    ${pool.demo?'<p>仅本次演示有效，切勿配置到正式平台。</p>':''}
    <pre id="appSecret" class="secret"></pre>
    <p>${action('copyText','appSecret',icon('copy')+'复制令牌')} <span role="status" data-copy-status></span></p>
    <p>应用只能调用已授权的能力，不能登录此控制台。请先复制并妥善保管，关闭后无法恢复。</p>`);
  // Never persist credentials to client state, URLs, examples or element attributes.
  $('#appSecret').textContent=result.token;
  $('#search').value='';$('#status').value='';
  const focusApp=()=>{
    editor.removeEventListener('close',focusApp);
    if (pool && isAdmin() && page==='apps') location.hash='apps/'+encodeURIComponent(app.id);
  };
  editor.addEventListener('close',focusApp);
}

function reviewedAppVersions(app){
  const {tokenVersion,revision,settingsVersion}=app;
  const current=appById(app.id);
  if(!Number.isSafeInteger(tokenVersion)||tokenVersion<1||!Number.isSafeInteger(revision)||revision<0||
      !Number.isSafeInteger(settingsVersion)||settingsVersion<0||!$('#warning').hidden||!current||
      current.tokenVersion!==tokenVersion||current.revision!==revision||current.settingsVersion!==settingsVersion||
      current.revokedAt!=null)throw Error('应用状态已变化或版本无法核对，请刷新后重新打开。');
  return {tokenVersion,revision,settingsVersion};
}

function rotateApplication(app){
  edit('轮换令牌',`${applicationIdentity(app)}
    <p>令牌版本 ${esc(app.tokenVersion)} · 授权版本 ${esc(app.revision)} · 到期时间 ${esc(date(app.expiresAt))}</p>
    <p class="notice">旧令牌会立即失效。请准备好更新对应平台的密钥。${app.submissionsPaused?'轮换后仍暂停新单。':''}</p>
    ${numberControl('新令牌有效天数','days',30,365)}`,'确认轮换',async d=>{
    const submittingForm=editHandler;
    const input={days:Number(d.get('days')),...reviewedAppVersions(app)},ticket=personalTokenTicket();
    let result;
    try{result=await request(appEndpoint(app.id,'rotate'),input);}
    catch(e){if(e.status>=400&&e.status<500&&e.status!==408)throw e;}
    if(!editor.open||editHandler!==submittingForm)return;
    if(!canRevealApplicationKey(ticket)||result?.id!==app.id||typeof result.token!=='string'||!/^cp_[A-Za-z0-9_-]{43}$/.test(result.token)){
      info('请核对轮换结果',applicationIdentity(app)+`<p role="alert">未能安全显示新令牌。原版本为 ${app.tokenVersion}，请刷新后对照令牌版本和审计记录，先与其他管理员核实。已轮换但未保存时需重新轮换。</p>`);
      return;
    }
    showAppKey(app,result);
  });
}

function revokeApplication(app){
  edit('撤销应用访问',`${applicationIdentity(app)}<p class="notice">撤销不可恢复。撤销后应用将失去调用和读取权限，待批和排队任务会取消，正在执行的工作可能已产生实际影响。请先检查结果。</p>
    <p>当前未完成 ${appCount(app.stats?.active)} 项。临时维护可改用「暂停新单」。</p>
    <p>令牌版本 ${esc(app.tokenVersion)} · 授权版本 ${esc(app.revision)}</p>
    <label>输入应用 ID <strong>${esc(app.id)}</strong><input required name="confirm" autocomplete="off"></label>`,
    '确认撤销',async d=>{
      if(d.get('confirm')!==app.id) throw Error('输入的应用 ID 与目标不一致');
      await request(appEndpoint(app.id,'revoke'),reviewedAppVersions(app));
      return '已撤销应用权限';
    });
}


// Preserve all original line endings, including a leading LF which HTML <pre> would otherwise remove.
// Also show a readable second copy if the sender supplied invisible or bidirectional controls.
function showReviewText(prompt) {
  const pre=$('#editor .approvalText');
  pre.textContent=prompt;
  const visible=prompt.replace(/[\p{Cf}\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u{e0000}-\u{e01ef}]/gu,
    ch=>'⟦U+'+ch.codePointAt(0).toString(16).toUpperCase().padStart(4,'0')+'⟧');
  if(visible===prompt) return;
  const message=document.createElement('p');
  message.className='notice';
  message.textContent='指令包含隐形或方向控制字符。下方用 ⟦U+…⟧ 标出其位置。如有疑问请暂停操作，向提交方核实。';
  const annotated=document.createElement('pre');
  annotated.className='controlText';
  annotated.textContent=visible;
  pre.before(message);
  pre.after(annotated);
}

// Own only this review. An earlier detail response must not replace another
// administrator action or reopen the original prompt after leaving the page.
let jobResolution=null;
function resetJobResolution(){
  const session=jobResolution;
  jobResolution=null;
  if(!session)return;
  session.events.abort();
  if(session.source&&session.source===selected)clearScopedDetail();
  if(!session.marker?.isConnected)return;
  $('#fields').replaceChildren();
  $('#editError').textContent='';
  editHandler=null;
  editor.close();
}
document.addEventListener('visibilitychange',()=>{if(document.hidden)resetJobResolution();});
window.addEventListener('pagehide',resetJobResolution);
window.addEventListener('storage',event=>{
  if(event.key===tokenKey||event.key===null)resetJobResolution();
});

async function resolveJob(id){
  if(!pool||!isAdmin()||!portalId.test(id)||document.hidden||submitting)return;
  if(!$('#warning').hidden)return toast('连接中断，请恢复同步后再核查。');
  resetJobResolution();
  const path='jobs/'+encodeURIComponent(id);
  const owner=pool.user.id,token=activeToken,route=location.hash;
  const source=$('#detail').open?selected:null;
  const session=jobResolution={events:new AbortController(),source};
  const live=()=>jobResolution===session&&pool?.user.id===owner&&isAdmin()&&
    activeToken===token&&sessionStorage.getItem(tokenKey)===token&&location.hash===route&&
    !document.hidden&&$('#warning').hidden;
  const active=()=>live()&&editor.open&&session.marker?.isConnected&&editHandler===submit;
  const read=async()=>{try{return await request(path);}catch{return null;}};
  // Leave the queue usable while reading. A newer interaction supersedes this one.
  const abandon=()=>{if(jobResolution===session){session.source=null;resetJobResolution();}};
  document.addEventListener('click',abandon,{capture:true,signal:session.events.signal});
  const job=await read();
  document.removeEventListener('click',abandon,true);
  if(!live()||submitting||source&&(!$('#detail').open||selected!==source||source.id!==id)||
    !source&&($('#detail').open||editor.open))return abandon();
  if(job?.id!==id||job.status!=='review'||typeof job.prompt!=='string'||
    !Number.isSafeInteger(job.attempts)||!Number.isSafeInteger(job.updatedAt)){
    abandon();
    return toast(job?.id===id?'任务状态已变化，请刷新后核对':'无法核对任务，请刷新后重试。');
  }
  if(source)clearScopedDetail();
  session.source=null;
  let postedNote=null;
  edit('核查结案',`<p id="resolutionNotice" class="notice">仅关闭调度记录，标为「已取消」。不会停止外部操作，不会自动重试，也不计入成功统计。请先在执行节点和业务系统核实实际状态。</p>
    ${infoRows({'任务 ID':id,...(job.appId?{'来源应用':job.appId+' / '+job.capability}:{}),'执行节点':nodeLabel(job),'执行智能体':agentLabel(job),'本次执行':'第 '+job.attempts+' 次','状态更新':date(job.updatedAt)})}
    <h3>完整任务指令</h3><pre class="approvalText" dir="auto"></pre>
    <label>核查说明（单行 4 至 160 字，勿含敏感或隐私信息）
      <textarea name="note" rows="3" required minlength="4" maxlength="160" placeholder="简述核实结果或处置情况"></textarea></label>
    <label class="tick"><input type="checkbox" name="verified" required>我已核实实际状态，确认仅关闭调度记录</label>`,
    '确认结案',submit);
  session.marker=$('#resolutionNotice');
  editor.addEventListener('close',()=>{if(!editor.open)abandon();},{signal:session.events.signal});
  showReviewText(job.prompt);

  // After an uncertain write only read the authoritative resolution. A
  // cancellation alone, or another administrator's note, cannot confirm ours.
  async function checkReceipt(){
    const record=await read();
    if(!active())return false;
    if(record?.id===id&&record.status==='cancelled'&&record.attempts===job.attempts&&record.resolution){
      if(record.resolution.actor===owner&&record.resolution.note===postedNote)
        return '已核对结案记录，调度记录已标为已取消';
      return '该任务已有其他结案记录，请到任务详情核对';
    }
    throw Error('暂未确认本次结案。可再次查询，系统不会重发。请按任务 ID 核对最新记录。');
  }
  async function submit(data){
    if(!active())return false;
    if(postedNote!==null)return checkReceipt();
    const note=String(data.get('note')||'').trim();
    if(/[\x00-\x1f\x7f]/.test(note)) throw Error('核查说明请使用单行文字，不要换行');
    if(note.length<4 || note.length>160 || !data.has('verified')) throw Error('请确认已核实，并填写 4 至 160 字的核查说明');
    const current=await read();
    if(!active())return false;
    if(!current)throw Error('无法核对最新状态，尚未提交。请检查连接后重试。');
    if(current.id!==id||current.status!=='review'||current.attempts!==job.attempts||
      current.updatedAt!==job.updatedAt||current.prompt!==job.prompt)
      throw Error('执行记录已变化，请关闭并重新核查');
    const fields=editForm.elements;
    if(fields.note.value.trim()!==note||!fields.verified.checked)
      throw Error('核查内容已变化，尚未提交。请重新确认。');
    postedNote=note;
    fields.note.readOnly=fields.verified.disabled=true;
    let result;
    try{result=await request(path+'/resolve',{note,expectedAttempt:job.attempts});}catch{}
    if(!active())return false;
    if(result?.id===id&&result.status==='cancelled')return '已核查结案，调度记录已标为已取消';
    $('#save').textContent='仅查询结案状态';
    return checkReceipt();
  }
}

const pendingAppJob=id=>pool.appApprovals.find(j=>j.id===id) || (jobHistory?.jobs||pool.jobs).find(j=>j.id===id&&j.appId&&j.status==='pending');
let apiGuideSession=null;
function resetApiGuide(){
  const session=apiGuideSession;
  apiGuideSession=null;
  session?.dispose();
}
function syncApiGuide(){
  apiGuideSession?.sync();
}

function guideGrant(app){
  // Availability, counters and recent use change while the dialog is open.
  // Never move a sample to a different grant, even under the same public ID.
  return JSON.stringify([app.revision,app.name,app.environment,app.platform,app.ownerLabel,app.createdAt,app.expiresAt,app.maxActive,app.dailyLimit,
    app.capabilities.map(({availability,...grant})=>grant)]);
}

function apiGuide(app){
  if(!pool||!isAdmin()||document.hidden||activeToken!==sessionStorage.getItem(tokenKey))return;
  if(!$('#warning').hidden)return toast('连接恢复后再查看接入示例。');
  if(app&&appStatus(app)!=='active')return toast('令牌已过期或撤销，请刷新应用。');
  resetApiGuide();
  const origin=apiOrigin(),owner=pool.user.id,token=activeToken,route=location.hash;
  const grant=app&&guideGrant(app);
  if(app&&!boundAppId(app.id))return toast('此应用 ID 不适合写入地址。请新建有效的应用 ID 后联调。');
  const id=app?.id||'your-app';
  const api=origin+'/api/v1/apps/'+id;
  const command=action=>'node integrations/agent-cli.mjs '+action+' --app-id '+id;
  const code=(id,title,value)=>`<div class="guideCode"><div class="tools"><strong>${title}</strong>
    ${action('copyText',id,icon('copy')+'复制')}<span data-copy-status role="status"></span></div>
    <pre id="${id}">${esc(value)}</pre></div>`;
  // Keep one trial per capability in this dialog. Changing client or
  // switching back to a capability must not lose its original receipt key.
  const trials=new Map();
  const caps=app?.capabilities||[{id:'summarize'}];
  const scope=app?`<p>已选择 <strong>${esc(app.name)}</strong>。在调用平台的密钥管理器中配置本应用令牌。</p>`:
    '<p>先接入一个应用，单独分配一组能力和一个令牌。请将下方的 your-app 和 summarize 换成实际应用 ID 和能力 ID。</p>';
  info(app?'应用接入示例':'选择平台连接方式',`<div id="guideHold" role="alert" hidden></div>
    <div id="guideBody">${scope}
    <div class="abScope">
      <div><strong>绑定应用</strong><code id="guideAppId">${esc(id)}</code></div>
      <p>先在调用方查询能力，确认返回的 <code>appId</code> 与上方 ID 完全一致。若不一致、缺失或请求失败，请停止派单并核对接入包与地址。</p>
      ${app?'<div id="guideBinding" role="status"></div>':''}
    </div>
    <div class="guideScope">
      <label>联调能力<select id="guideCapability" ${app?'':'disabled'}>${caps.map(c=>option(c.id,c.id)).join('')}</select></label>
      <label>接入方式<select id="platformMode">
      <option value="mcp">远程 MCP · Streamable HTTP</option><option value="stdio">本机 MCP · stdio</option>
      <option value="http">OpenAPI / HTTP 工作流</option><option value="cli">命令行联调</option></select></label>
    </div>
    ${app?'<div id="guideQuota" role="status"></div>':''}
    <div class="appEntryCheck">
      <label>调用程序运行在哪里<select id="guideLocation">
        <option value="local">调度主机本机进程</option><option value="container">Docker 容器</option>
        <option value="network">局域网或专网内其他机器</option><option value="cloud">外部云平台</option>
      </select></label>
      <code>${esc(origin)}</code>
      <p role="status" id="guideLocationHint"></p>
      <small>仅按当前配置提示，未发起网络请求，也不代表已连通。</small>
    </div>
    <div class="guideTrial">
      <p id="guideSummary"></p>
      <div><strong>本次请求号</strong><button type="button" class="simple" id="guideRenew">生成新请求号</button></div>
      <code id="guideRequest" aria-live="polite"></code>
      <small>切换接入方式会沿用本次请求号。离开前请保存，未收到结果时用原号核对。此页只生成示例。</small>
    </div>
    <div id="guideExamples">
    <p class="notice">${pool.demo?'此示例仅用于本机演示，禁止提交机密资料或转发演示端口。':!pool.appUrl?
      `未设置 APP_URL。以下 ${esc(origin)} 示例仅适合调度器本机直连，回环地址在手机上指向手机自身。跨机前请发布独立 HTTPS 应用入口并设置 APP_URL。`:
      '请使用应用专用令牌，禁止把管理令牌或 Worker 凭据交给外部平台。'}</p>
    <div data-mode="mcp">
      ${code('mcpUrl','MCP 服务地址',api+'/mcp')}
      <p>在平台的远程 MCP 服务设置中添加以上地址，选择支持 Bearer 认证的连接。平台如只支持 OAuth，请改用 HTTP 工具或本机 stdio 适配器。</p>
    </div>
    <div data-mode="stdio" hidden>
      <p>在运行 Agent 客户端的设备准备 Node.js 和 ClawPool 接入包。启动命令填 node，参数使用本机适配器的绝对路径。</p>
      ${code('mcpArgs','参数示例','/absolute/path/to/ClawPool/integrations/mcp.mjs')}
      <p>从平台密钥管理器注入环境变量 CLAWPOOL_APP_TOKEN。不要把令牌写入共享配置。</p>
      ${code('mcpRoot','环境变量 CLAWPOOL_URL',origin)}
      ${code('mcpExpected','环境变量 CLAWPOOL_EXPECT_APP_ID',id)}
      <p>使用 RC51 或之后的接入包。早期适配器不识别应用 ID 环境变量。</p>
    </div>
    <div data-mode="mcp stdio">
      <p>先调用 <code>clawpool_capabilities</code>，核对能力 ID 和用途。新请求请确认 <code>submissionsPaused</code> 不为 true、设备可接单且 <code>quota.blockers</code> 为空。<span data-guide-new>确认后用 <code>clawpool_submit</code> 提交。</span></p>
      ${code('mcpPayload','工具参数示例','')}
      <p>未收到任务 ID 时，调用 <code>clawpool_receipts</code>。下方已填入本次请求号。核对旧任务时，请替换成提交时的原号。</p>
      ${code('mcpReceipts','核对回执 · 工具参数','')}
      <p>用 <code>clawpool_get</code> 查询任务，取消未执行任务使用 <code>clawpool_cancel</code>。两者都传入返回的 <code>id</code>。</p>
    </div>
    <div data-mode="http" hidden>
      ${code('schemaUrl','导入 OpenAPI 描述',api+'/openapi.json')}
      <p>导入时将服务器根地址核对为 <strong>${esc(origin)}</strong>。如显示相对地址 /，请在验证真实入口后再填入应用令牌。HTTP 密钥管理中配置 Authorization 请求头和 Bearer 认证。正文使用 application/json。</p>
      ${code('catalogUrl','GET · 查询授权能力',api+'/capabilities')}
      ${code('submitUrl','POST · 提交任务',api+'/jobs')}
      ${code('sampleBody','JSON 请求体','')}
      ${code('receiptUrl','POST · 用原请求号核对回执',api+'/receipts')}
      ${code('receiptBody','按本次请求号核对，仅查询当前应用','')}
      ${code('pollUrl','GET · 用返回的 id 查询结果',api+'/jobs/{id}')}
      ${code('cancelUrl','POST · 取消待批或排队任务，正文为 {}',api+'/jobs/{id}/cancel')}
    </div>
    <div data-mode="cli" hidden>
      <p>在接入包根目录，将令牌通过密钥管理工具注入环境变量 CLAWPOOL_APP_TOKEN。<span data-guide-new>示例使用兼容 POSIX 的终端，验证指令与其他接入方式相同。</span></p>
      ${code('cliRoot','环境变量 CLAWPOOL_URL',origin)}
      ${code('checkCli','先查询能力',command('capabilities'))}
      ${code('capacityCli','核对所选能力与额度','')}
      <p>只读检查不会预留名额。请先核对 <code>ready</code> 和 <code>reason</code>。若尚未就绪，暂缓新请求。核对原回执无需等待额度恢复。</p>
      ${code('submitCli','确认后提交','')}
      ${code('receiptCli','用本次请求号核对回执','')}
      ${code('waitCli','替换 JOB_ID 后等待任务状态',command('wait')+' --id JOB_ID --seconds 30')}
      ${code('resultCli','用同一任务 ID 读取正文',command('result')+' --id JOB_ID')}
      <p><code>result</code> 只查询一次。退出码 0 时才输出正文，1 表示命令或接口错误，2 表示仍在等待，3 表示未成功或待核查，4 表示结果有警告。请勿把敏感正文写入共享日志。</p>
    </div>
    <p class="notice">批量查回执时，示例启用了 <code>includeOutputWarnings</code>。成功回执的 <code>outputWarning</code> 非空或缺失时，请暂停后续处理。空字符串表示没有已知警告，使用正文前仍要单独查询任务。</p>
    <p id="guideOutputRule" class="notice"><strong>先核对结果</strong>　只有状态为 <code>succeeded</code>、没有 <code>outputWarning</code> 且 <code>output</code> 是非空白文本时才可使用正文。遇到警告、成功但没有正文、响应异常或 <code>review</code>，请保留任务 ID，停止自动处理，交人工核查，勿自动重投。</p>
    <p>每项新任务使用唯一 requestId。提交结果不明时，先用原请求号核对，也可请管理员在「应用接入 → 核对回执」中查询。每次允许 1 至 50 个不同的请求号，区分大小写。未查到回执不能证明提交失败。遇到 found 为 false 或 needsReview 为 true，请联系管理员核实，切勿自动重发。</p>
    </div>
    <details class="appHelp"><summary>调用失败或没有结果，如何排查</summary>
      <dl>
        <dt>连不上或证书报错</dt><dd>在调用程序所在网络核对专用入口与证书。不要关闭 TLS 校验，也不要用 Worker 的接入端口。</dd>
        <dt>401 / 403 / 404</dt><dd>分别核对令牌是否有效、绑定的应用 ID 与授权范围、完整接口路径和任务归属。令牌轮换后需更新平台保存的密钥。</dd>
        <dt>409 / 423 / 429</dt><dd>核对原请求号与任务状态、新单开关、每日额度及未完成数。频率超限请降低轮询频率，勿改号重试。</dd>
        <dt>已经受理</dt><dd>查询间隔至少两秒。pending 等待管理员审批，queued 等待设备接单。待审超过一小时或从提交起满 24 小时仍在排队会取消。</dd>
      </dl>
    </details></div>`);
  const body=$('#guideBody'),hold=$('#guideHold'),choice=$('#guideCapability'),mode=$('#platformMode');
  const renew=$('#guideRenew'),summary=$('#guideSummary'),key=$('#guideRequest');
  const caller=$('#guideLocation');
  if(!applicationEntry().loopback)caller.value='network';
  if(['dify','n8n','coze','http'].includes(app?.platform))mode.value='http';
  const events=new AbortController(),options={signal:events.signal};
  let invalid='',suspendedAt=null,previous='';
  const session=apiGuideSession={sync,dispose(){
    events.abort();
    trials.clear();
    if(!hold.isConnected)return;
    $('#fields').replaceChildren();
    if(editor.open)editor.close();
  }};
  function suspend(){
    suspendedAt=version;
    sync();
  }
  function holdGuide(message){
    // Remove obsolete examples from the document, including hidden modes
    // and copy actions. Keep the original numbers for manual receipt checks.
    body.remove();
    const number=key.textContent;
    const numbers=[...trials].map(([id,value])=>`<div><b>${esc(id)}</b><code${number===value?' id="guideRequest"':''}>${esc(value)}</code></div>`);
    update(hold,`<strong>${esc(message)}</strong><p>暂勿提交。请保存原请求号，返回应用详情核对回执。</p>
      ${app?`<p>应用 · ${esc(app.id)}</p>`:''}${numbers.join('')}`);
    hold.hidden=false;
    previous='';
  }
  function sync(newNumber=false){
    if(session!==apiGuideSession)return;
    if(!editor.open||!hold.isConnected||!pool||!isAdmin()||pool.user.id!==owner||route!==location.hash||
      activeToken!==token||token!==sessionStorage.getItem(tokenKey))return resetApiGuide();
    if(invalid)return;
    if(document.hidden||!$('#warning').hidden||version===suspendedAt)return holdGuide('等待重新同步授权和额度');
    const latest=app&&appById(app.id);
    if(apiOrigin()!==origin)invalid='应用入口已变更，请核对后重新打开示例。';
    else if(app&&!latest)invalid='当前应用不可用，请重新核对。';
    else if(app&&appStatus(latest)!=='active')invalid='令牌'+appStatusNames[appStatus(latest)]+'，接入示例已停用。';
    else if(app&&latest.tokenVersion!==app.tokenVersion)invalid='令牌已轮换，请核对后重新打开示例。';
    else if(app&&guideGrant(latest)!==grant)invalid='应用授权或有效期已变化，请核对后重新打开示例。';
    const cap=app?latest?.capabilities.find(c=>c.id===choice.value):caps[0];
    if(!cap&&!invalid)invalid='能力已变化，请重新核对。';
    if(invalid)return holdGuide(invalid);
    hold.hidden=true;
    hold.replaceChildren();
    if(!body.isConnected)hold.after(body);
    const {problem,hint}=applicationEntry(caller.value);
    $('#guideExamples').hidden=!!problem;
    const hintField=$('#guideLocationHint');
    if(hintField.textContent!==hint)hintField.textContent=hint;
    hintField.classList.toggle('notice',!!problem);
    const q=app&&appQuota(latest),available=!problem&&cap.form?.mode!=='required'&&(!app||!latest.submissionsPaused&&!!q&&!q.blockers.length);
    if(app){
      update($('#guideQuota'),quotaPanel(latest,q));
      update($('#guideBinding'),catalogStamp(latest));
    }
    const note=cap.form?.mode==='required'?'该能力只接受业务表单。请从「应用中心 → API 管理」获取版本和字段。此处仅提供查询与回执示例。':app?['设备'+(capStatusNames[cap.availability]||'待确认'),cap.approval?'逐次审批':'自动排队',
      cap.description].join(' · '):'示例能力，接入时请改为实际获准的能力 ID。';
    if(summary.textContent!==note)summary.textContent=note;
    if(newNumber&&available||!trials.has(cap.id))trials.set(cap.id,'trial-'+crypto.randomUUID());
    const requestId=trials.get(cap.id),stamp=requestId+':'+available;
    if(stamp===previous)return;
    previous=stamp;
    key.textContent=requestId;
    renew.disabled=!available;
    const prompt='仅回复「应用联调成功」，不调用工具，不访问外部系统。';
    const input=JSON.stringify({capability:cap.id,requestId,prompt},null,2);
    const cli="printf '%s' '"+prompt+"' | "+command('submit')+' --capability '+cap.id+' --request-id '+requestId;
    for(const el of body.querySelectorAll('[data-guide-new]'))el.hidden=!available;
    for(const [id,value] of [['#mcpPayload',input],['#sampleBody',input],['#submitUrl',api+'/jobs'],['#submitCli',cli]]){
      const field=$(id);
      field.textContent=available?value:'';
      field.closest('.guideCode').hidden=!available;
    }
    for(const id of ['#mcpReceipts','#receiptBody'])$(id).textContent=JSON.stringify({requestIds:[requestId],includeOutputWarnings:true});
    $('#capacityCli').textContent=command('capacity')+' --capability '+cap.id;
    $('#receiptCli').textContent=command('receipts')+' --include-output-warnings --request-id '+requestId;
    for(const label of body.querySelectorAll('[data-copy-status]'))label.textContent='';
  }
  choice.onchange=()=>sync();
  caller.onchange=()=>sync();
  renew.onclick=()=>sync(true);
  mode.onchange=()=>{
    for(const panel of body.querySelectorAll('[data-mode]'))panel.hidden=!panel.dataset.mode.split(' ').includes(mode.value);
  };
  mode.onchange();
  editor.addEventListener('close',()=>{if(!editor.open)resetApiGuide();},options);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)suspend();},options);
  window.addEventListener('pagehide',suspend,options);
  window.addEventListener('storage',e=>{if(e.key===tokenKey||e.key===null)resetApiGuide();},options);
  sync();
}

async function copyGuide(control,id){
  if(!portalId.test(id)) return;
  syncApiGuide();
  const field=document.getElementById(id);
  if (!field||!editor.open||!editor.contains(field)||!editor.contains(control)||field.tagName!=='PRE'||!field.textContent||field.closest('[hidden]'))return;
  const note=control.parentElement.querySelector('[data-copy-status]'),value=field.textContent;
  const current=()=>editor.open&&editor.contains(field)&&field.textContent===value&&!field.closest('[hidden]');
  try {
    await navigator.clipboard.writeText(value);
    if(current())note.textContent=id==='appSecret'?'已复制，请使用后清除剪贴板。':'已复制';
  } catch {
    if(!current())return;
    const r=document.createRange();
    r.selectNodeContents(field);
    const selection=window.getSelection();
    selection.removeAllRanges();
    selection.addRange(r);
    note.textContent='已选中，请手动复制。';
  }
}

async function portalAction(control){
  if (!isAdmin()) return;
  const {action:verb,id}=control.dataset;
  const app=appById(id);
  switch(verb){
    case 'resolveJob': return resolveJob(id);
    case 'firstConnect': return $('#addDevice').click();
    case 'firstJob': return guidedJob(id);
    case 'openGuide': return apiGuide();
    case 'clearTicket':
      if (control.hasAttribute('data-registration')) {
        const registrationId=control.dataset.registration;
        if(!pool.enrollments.some(t=>t.id===id&&t.claimed&&t.registrationId===registrationId))
          return toast('设备登记状态已变化，请刷新');
        return edit('撤销未上线登记',`<p>设备 <strong>${esc(id)}</strong> 已经兑换接入码，尚未发来首次心跳。</p>
          <p>若本机配置仍在，请先检查 Worker 是否启动、HTTPS 地址和证书是否正确。仅当无法继续原登记时才撤销。</p>
          <p>撤销后原设备令牌立即失效。如需重新接入，请重新签发接入码。</p>
          <label>输入节点 ID 确认<input name="checkedNode" required autocomplete="off" autocapitalize="off" spellcheck="false"></label>`,
          '确认撤销登记',async data=>{
            if(data.get('checkedNode')!==id)throw Error('请输入完整且大小写一致的节点 ID');
            await request(endpoint('nodes',id,'withdraw'),{registrationId,confirm:id});
            return '已撤销未上线登记，可以重新签发接入码';
          });
      }
      const ticket=pool.enrollments.find(t=>t.id===id&&!t.claimed&&t.inviteId===control.dataset.invite);
      if (!ticket) return toast('设备接入状态已变化，请刷新');
      if (confirm('确定撤销 '+id+' 的接入码？如果执行机已经使用此码，请先核实设备状态。'))
        return change(endpoint('nodes',id,'revoke'),{invitationOnly:true,expiresAt:ticket.expiresAt,inviteId:ticket.inviteId},'接入码已撤销');
      return;
    case 'copyText': return copyGuide(control,id);
    case 'approvalDemo': {
      if(!pool.approvalDemo||appById('approval-lab'))return;
      return edit('演练应用审批',`<div id="practiceApproval">
        <p>创建一个模拟应用，提交 3 条需要你逐一审批的请求。无需配置令牌或连接外部平台。</p>
        <ol><li>打开一条请求，核对原文、岗位、智能体和允许使用的 Mac。</li>
        <li>尝试批准一条、拒绝一条。第三条可用来观察独占桌面的审批。</li>
        <li>到「任务队列」打开任务，查看审批记录和模拟执行结果。</li></ol>
        <p class="notice">仅使用本机模拟数据，不调用模型，也不会操作真实桌面。每次启动演示可创建一组。</p>
      </div>`,'创建 3 条模拟请求',async()=>{
        const origin=$('#practiceApproval');
        try{
          const {id}=await request('apps/approvals/demo',{});
          await refresh();
          if(editor.open&&origin.isConnected&&pool?.approvalDemo&&page==='apps')openApprovals(id);
        }catch{
          await refresh();
          if(editor.open&&origin.isConnected&&pool?.approvalDemo&&appById('approval-lab')){
            if(page==='apps')openApprovals('approval-lab');
          }
          else throw Error('暂未确认演练结果，请刷新应用列表查看。');
        }
      });
    }
    case 'appCreate': return appEditor();
    case 'appSettings': return app&&manageApplication(app,false);
    case 'appIntake': return app&&manageApplication(app,true);
    case 'appEdit': return app && openAppGrants(id);
    case 'appGrantHistory': return app && openAppGrants(id,true);
    case 'capAdd': return addCap()?.querySelector('input')?.focus();
    case 'capRemove':
      if ($('#grantEditor').children.length<2) return;
      control.closest('.grantEntry').remove(); labelCaps();
      return;
    case 'approvals': return openApprovals(id);
    case 'appDecision': return openApprovals(control.dataset.app,{id,appId:control.dataset.app},true);
    case 'appReview': return control.closest('#apList')?approvalSession?.review(id):reviewApplicationJob(id);
    case 'appReject': return approvalSession?.reject?.(id);
    case 'appClone': return app && appEditor(app);
    case 'appReceipts': return app && openAppReceipts(app.id);
    case 'appLedger': {
      if(!app||page!=='apps')return;
      const cap=control.dataset.capability;
      if(cap && !app.capabilities.some(c=>c.id===cap))return toast('应用授权已改变，请刷新后查看月报。');
      return openLedger(null,cap?{app:id,capability:id+'/'+cap}:{app:id});
    }
    case 'appJobs': {
      if(!app || page!=='apps')return;
      const owner=pool.user.id,token=activeToken;
      location.hash='jobs';
      window.addEventListener('hashchange',()=>{
        if(pool?.user.id!==owner || token!==activeToken || page!=='jobs' || !isAdmin() || !appById(id))return;
        setJobScope(app);
        openHistory('search');
      },{once:true});
      return;
    }
    case 'appConnect': return app && apiGuide(app);
    case 'appRotate': return app && rotateApplication(app);
    case 'appRevoke': return app && revokeApplication(app);
  }
}
