'use strict';

function transportLabel(node){
  const label=nodeFilter.transport(node);
  return (node.online||label==='待确认'?'':'上次 · ')+label;
}
function transportNote(n){
  const m=n.machine;
  if(!m?.transport)return '尚无可识别的接入信息，请等待新心跳或更新 Worker。';
  const source=m.transportInferred?'根据最近心跳请求推断，代理可能改写入口信息。':'来自 Worker 最近一次心跳。';
  if(m.transport==='loopback')return source+'本机 HTTP 回环不使用 HTTPS 证书。';
  if(m.transport==='worker-lan')return source+'最近请求匹配私网 9443 入口。同一入口共用服务端证书，设备凭据各自独立。';
  return source+'证书由实际 HTTPS 入口提供。仅凭接入类型无法判定具体证书或 VPN 路由。';
}
function certificateAccessSummary(){
  const groups=[
    ['reported','私网 9443 · 心跳上报并匹配入口'],
    ['inferred','私网 9443 · 仅按请求推断'],
    ['local','本机回环 HTTP · 无需证书'],
    ['other','其他 HTTPS · 需核对实际入口'],
    ['unknown','接入方式待确认']
  ];
  const categories=new Map(groups.map(([key])=>[key,[]]));
  for(const node of pool.nodes){
    const m=node.machine,t=m?.transport;
    const key=t==='worker-lan'?(m.transportInferred?'inferred':'reported'):
      t==='loopback'?'local':t?'other':'unknown';
    categories.get(key).push(node);
  }
  const entries=groups.map(([key,title])=>{
    const nodes=categories.get(key);
    if(!nodes.length)return '';
    return `<div class="mgCertSet" data-cm-transport="${key}">
      <div class="mgCertLabel"><strong>${title}</strong>
        <span>${nodes.filter(n=>n.online).length} 台在线 · 共 ${nodes.length} 台</span></div>
      <div class="mgCertDevices">${nodes.map(n=>
        `<a href="#nodes/${esc(n.id)}/enrollment" title="${esc(transportLabel(n))}">
          <span>${esc(n.name?n.name+' · '+n.id:n.id)}${n.online?'':'（离线）'}${n.machine?.transportInferred&&key!=='inferred'?'（推断）':''}</span>${icon('next')}</a>`).join('')}</div>
    </div>`;
  }).join('');
  return `<section class="panel mgCert"><h2>证书与设备接入</h2>
    <p>同一 HTTPS 入口的设备共用该入口的服务端证书，每台设备使用独立凭据。此处续签仅作用于受管的 Caddy 9443 入口。</p>
    <p>以下按最近心跳分组，离线设备显示上次记录。代理可能改变判断，点击设备核对接入配置。不同 HTTPS 入口请分别确认实际使用的证书。</p>
    <div class="mgCertGroups" data-scroll-key="certificate-transports">${entries||'<p>暂无设备接入记录。</p>'}</div></section>`;
}

function workerConsoleGuide(n){
  if(!canOperate()||pool.demo)return;
  info('如何打开执行机控制台',`
    <p>请在${n?'目标 Mac「'+esc(n.name?n.name+' · '+n.id:n.id)+'」':'目标 Mac'} 上使用安装 Worker 的普通用户操作。管理后台不会远程启动本机设置页。</p>
    <div><h3>从访达打开</h3>
      <p>进入这台 Mac 的 Worker 安装目录，双击 <strong>执行机控制台.command</strong>。若已接入，请使用原安装目录，选择已有设备，无需重新兑换接入码。</p></div>
    <div><h3>从终端打开</h3><p>进入同一安装目录，在终端执行下面的命令。</p>
      <pre><code>zsh ./执行机控制台.command</code></pre></div>
    <p>浏览器会自动打开仅本机可用的临时页面，可检测 OpenClaw、调整接单设置和管理登录自启。请保留终端窗口，不要转发或收藏临时网址。</p>
    ${isAdmin()?'<div><h3>一次授权，集中管理</h3><p>打开「调度端托管 → 编辑托管范围」，按需启用创建智能体、追加成员、提高并发、模型、技能或官方稳定版升级。后台将按各机上报的权限提供单台和批量操作。</p></div>':''}
    <p>空闲 30 分钟后页面会失效，重新双击文件即可。关闭控制台不影响已启动的 Worker。</p>`);
}

function controllerBuild(){
  const label=esc(pool.controllerVersion||'版本待确认');
  return /^[0-9a-f]{40}$/.test(pool.controllerRevision||'')?
    label+' · 源码 <code title="'+pool.controllerRevision+'">'+pool.controllerRevision.slice(0,9)+'</code>':label;
}

// The dashboard, secondary navigation and quick search share one set of
// destinations. Nested pages keep the parent tab selected.
function managementSections(){
  return [
    ['oncall','mgOncall','值班助手','events','持续跟踪设备、接管告警、对话授权与操作','运维 巡检 记忆 自动 研判'],
    ['availability','mgAvailability','调度主备','server','查看主调度端和备用节点的在线状态','主备 高可用 备用 HA'],
    ['configuration','mgConfiguration','设备配置','settingsGear','管理模型、请求地址、密钥与 Mac 设置','OpenClaw API Key 供应商 渠道 Token 路由 轮换 临时防休眠'],
    ['verification','mgVerification','集群核验','check','核对设备保存值、运行差异和变更记录','设置生效 配置漂移 诊断'],
    ['healing','mgHealing','自愈策略','refresh','配置受控重启、隔离、资源保护与诊断','恢复 自动 重启 网关 降载'],
    ['reliability','mgReliability','任务核查','jobs','业务编号、异常隔离、人工接管与补偿记录','可靠性 重试 超时 补传 防重'],
    ['dispatch','mgDispatch','调度策略','controls','调整负载阈值、并发保留比例和磁盘提醒','高负载 CPU 内存 降载 资源紧张'],
    ['elastic','mgElastic','动态并发与资源画像','controls','设备并发范围、资源样本与浏览器上限','负载 容量 预测 桌面','dispatch'],
    ['storage','mgStorage','存储配额','file','调整每个账号的资料和产出文件容量','知识库 额度 个人空间 容量'],
    ['services','mgServices','服务体检','server','检查容器、自启和必需服务范围','Docker Redis Temporal 监控 服务管理'],
    ['backups','mgBackups','备份管理','backupIcon','创建加密快照和验证备份','调度端备份 快照 数据库 校验'],
    ['versions','mgVersions','版本与升级','updateIcon','检测和批量升级 Worker，核对 OpenClaw 升级授权','远程更新 WORKER_UPGRADES 授权'],
    ['rollouts','mgRollouts','分阶段升级','updateIcon','软件清单、发布计划、健康观察与停止','灰度 试点 Worker OpenClaw Node RustDesk','versions'],
    ['notifications','mgNotices','通知设置','bell','配置关注、离线、审批与到期提醒','通知管理 手机推送'],
  ].filter(([key])=>key!=='availability'||pool.ha)
    .map(([key,id,title,icon,subtitle,aliases,parent])=>({
      key,id,title,icon,subtitle,aliases,parent,destination:'management/'+key
    }));
}

function managementTabs(){
  return Object.fromEntries([['home','管理概览'],...managementSections().map(s=>[s.key,s.title])]);
}

function renderManagement(force=false){
  if(page!=='management'||!canOpen('management'))return;
  const sections=managementSections();
  const selected=sections.find(s=>s.key===location.hash.split('/')[1]);
  const tab=selected?.key||'home';
  const identity=JSON.stringify([tab,pool.user.id,['configuration','reliability'].includes(tab)?location.hash:'']);
  let panel=$('#managementPanel');
  if(!panel||panel.dataset.view!==identity){
    update($('#content'),`<div id="mgCenter">
      <div class="mgTabs" role="navigation" aria-label="管理中心"></div>
      <div id="managementPanel" data-view="${esc(identity)}"></div></div>`);
    panel=$('#managementPanel');
  }
  // Update the switcher independently. A new HA report must not reset a form.
  const bar=panel.previousElementSibling;
  const tabs=[{key:'home',destination:'management',title:'管理概览',icon:'home'},...sections.filter(s=>!s.parent)];
  update(bar,tabs.map(s=>
    `<a href="#${s.destination}"${s.id?` data-manage="${s.id}" title="${esc(s.subtitle)}"`:''}${s.key===(selected?.parent||tab)?' aria-current="page"':''}>${icon(s.icon)}<span>${esc(s.title)}</span></a>`).join(''));
  if(tab==='availability')return renderAvailability(panel);
  if(tab==='oncall')return renderOnCall(panel);
  if(tab==='elastic')return renderElastic(panel);
  if(tab==='rollouts')return renderStages(panel);
  if(tab==='reliability')return renderReliability(panel);
  if(tab==='healing')return renderHealing(panel);
  if(tab==='verification')return renderVerification(panel);
  if(tab==='configuration')return renderDeviceConfig(panel);
  if(tab==='dispatch'||tab==='storage')return renderResourcePolicy(panel,tab);
  if(tab==='services')return renderManagedServices(panel);
  if(tab==='backups')return renderManagedBackups(panel,force);
  if(tab==='versions')return renderManagedVersions(panel);
  return renderManagementLinks(panel,tab);
}

function renderManagementLinks(panel,tab){
  const offline=!$('#warning').hidden;
  const features=new Map(quickFeatures().map(f=>[f.id,f]));
  const groups=tab==='notifications'?
    [['手机通知',['followNotices','outageNotices','approvalNotices','expiryNotices']]]:
    [['调度端',['mgOncall','mgDispatch','mgElastic','mgStorage','mgServices','certificates','mgBackups','mgVersions','mgRollouts','mgNotices','endpoints']],
     ['设备接入与运维',['mgConfiguration','mgVerification','mgHealing','workerConsole','pendingEnrollments','batches','connections','blueprints','readiness','trialCoverage','operationBatches','load','coverage']],
     ['任务与资料',['mgReliability','agents','jobs','queue','schedules','workflows','files','results','resultAttention','executions']],
     ['应用与审批',['apps','guide','appUnread','appExpiry','appLimited','appPaused','appOrders','approvals']],
     ['权限与用量',['users','orgDepartments','orgPositions','targetGuides','usage','ledger','pricing','budgets','audit']]];
  const intro=tab==='notifications'?'分别配置当前账号的提醒内容和接收方式，打开设置不会发送通知。':
    `当前调度端 ${controllerBuild()} · ${pool.nodes.filter(n=>n.online).length} / ${pool.nodes.length} 台设备在线${pool.workerReleaseVersion?' · 已验签 Worker 包 '+esc(pool.workerReleaseVersion):''}`;
  function entry({id,icon:glyph,title,subtitle}){
    const element=`<span class="mgGlyph">${icon(glyph)}</span><span><b>${esc(title)}</b><small>${esc(subtitle)}</small></span>${icon('next')}`;
    return `<button type="button" class="mgLink" data-manage="${id}" ${offline?'disabled':''}>${element}</button>`;
  }
  const policy=pool.outagePolicy;
  const threshold=tab==='notifications'&&isAdmin()&&!pool.demo&&policy?`<section class="mgHelp panel">
    <div><h2>离线告警阈值 · ${esc(policy.minutes)} 分钟</h2>
    <p>全局设置，适用于所有设备。调度器重启后先等待相同时长再记录新中断。派单仍要求 20 秒内收到有效心跳。</p></div>
    <button type="button" id="outagePolicyEdit" ${offline?'disabled':''}>调整阈值</button></section>`:'';
  // Keep the search field outside the refreshing dashboard body. No names,
  // queries or aliases are written to URL, history or browser storage.
  const searchable=tab==='home';
  // Keep the overview compact. A query can also find any other allowed shortcut.
  const extraLabel='其他可用功能';
  const shortcuts=searchable?[...panel.previousElementSibling.querySelectorAll('a[data-manage]')]:[];
  const inBar=new Set(shortcuts.map(link=>link.dataset.manage));
  if(searchable){
    const linked=new Set(['management',...inBar,...groups.flatMap(([,ids])=>ids)]);
    groups.push([extraLabel,[...features.keys()].filter(id=>!linked.has(id))]);
  }
  if(searchable&&!panel.querySelector('#mgSearch')){
    panel.innerHTML=`<div class="mgFind"><label for="mgSearch">${icon('settingsGear')}查找管理功能</label>
      <input id="mgSearch" type="search" autocomplete="off" maxlength="80" placeholder="如 升级、审批、备份">
      <button type="button" id="mgClear">清除</button>
      <span id="mgMatches" role="status"></span></div><div id="mgDestinations"></div>`;
  }
  const body=searchable?panel.querySelector('#mgDestinations'):panel;
  const standby=searchable&&pool.ha?'<section class="mgHelp panel"><div><h2>主调度端 · '+esc(pool.ha.owner)+'</h2><p>第 '+esc(pool.ha.epoch)+' 任 · '+pool.ha.members.filter(m=>m.node!==pool.ha.owner&&m.recent).length+' 台近期在线的备用节点</p></div></section>':'';
  update(body,`<p class="mgIntro">${intro}</p>`+threshold+standby+groups.map(([title,ids])=>
    `<section class="mgGroup" ${title===extraLabel?'data-search-only hidden':''}><h2>${title}</h2><div class="mgItems">${ids.filter(id=>!inBar.has(id)).map(id=>features.get(id)).filter(Boolean).map(entry).join('')}</div></section>`
  ).join(''));
  if(searchable){
    const input=panel.querySelector('#mgSearch'),count=panel.querySelector('#mgMatches');
    function filter(){
      const words=input.value.trim().toLowerCase().split(/\s+/);
      const standby=body.querySelector('.mgHelp');
      if(standby)standby.hidden=!!words[0];
      const matches=(id,group)=>{
        const entry=features.get(id);
        const haystack=[group,entry?.title,entry?.subtitle,entry?.aliases].join(' ').toLowerCase();
        return !!entry&&words.every(w=>haystack.includes(w));
      };
      let topMatches=0;
      for(const link of shortcuts){
        const id=link.dataset.manage;
        const match=matches(id,groups.find(([,ids])=>ids.includes(id))?.[0]);
        link.classList.toggle('mgMatch',!!words[0]&&match);
        if(match)topMatches++;
      }
      let total=topMatches;
      for(const group of body.querySelectorAll('.mgGroup')){
        const extra=group.hasAttribute('data-search-only');
        if(extra&&!words[0]){group.hidden=true;continue;}
        let shown=0;
        const title=extra?'':group.querySelector('h2').textContent;
        for(const link of group.querySelectorAll('[data-manage]')){
          link.hidden=!matches(link.dataset.manage,title);
          if(!link.hidden)shown++;
        }
        total+=shown;
        group.hidden=!shown;
      }
      const message=total?'共 '+total+' 项'+(words[0]&&topMatches?'，上方已标出 '+topMatches+' 项':''):'未找到匹配功能，请更换关键词';
      if(count.textContent!==message)count.textContent=message;
    }
    input.oninput=filter;
    panel.querySelector('#mgClear').onclick=()=>{input.value='';filter();input.focus();};
    filter();
  }
  panel.onclick=e=>{
    if(threshold&&e.target.closest('#outagePolicyEdit')){
      return edit('调整全局离线告警阈值',`<label>连续无心跳时长（分钟）
        <input type="number" required min="1" max="60" step="1" name="minutes" value="${esc(policy.minutes)}"></label>
        <p>可选 1 至 60 分钟，默认 2 分钟。缩短时长可能在下次扫描时立即触发提醒。已记录的中断和个人通知开关保持不变。</p>`,
        '保存全局设置',async form=>{
          if(!isAdmin()||pool.demo||!operationOnline())throw Error('请核对当前权限和连接');
          const saved=await request('outage-policy',{minutes:Number(form.get('minutes')),revision:policy.revision});
          return '全局离线告警阈值已设为 '+saved.minutes+' 分钟';
        });
    }
    const id=e.target.closest('[data-manage]')?.dataset.manage;
    if(id&&features.has(id)&&panel.isConnected&&canOpen('management'))quickVisit({kind:'feature',id});
  };
}

function releaseSummary(n){
  const m=n?.machine,proof=m?.upgradeCheck;
  if(!proof)return '<small>尚无运行版本报告，请用新版 Worker 核验。</small>';
  const current=n.online&&m.gateway&&m.version===proof.cliVersion&&Math.abs(pool.now-proof.checkedAt)<=120000;
  const state=proof.split?'版本不一致':proof.pending?'待激活或待确认':!proof.healthy?'核验时网关异常':current?'运行版本一致':'上次核验一致';
  return `<small class="${!current||!proof.healthy||proof.pending||proof.split?'mgAttention':''}">Gateway · ${esc(proof.gatewayVersion)} · ${state}</small>
    <small>核验于 ${date(proof.checkedAt)}</small>
    ${proof.latestVersion?`<small>软件源最新 · ${esc(proof.latestVersion)}${proof.latestVersion===m.version?'（已安装）':''}</small>`:''}`;
}

function openClawChoice(n,offline){
  const m=n.machine;
  const {issue,versions}=clawUpgradeReview([n]).items[0];
  const latest=m?.upgradeCheck?.latestVersion;
  const newer=clawUpgradeTag(latest)&&clawUpgradeTag(m?.version)&&clawUpgradeCompare(latest,m.version)>0;
  const blocked=newer&&!versions.includes(latest);
  const granted=m?.delegation?.upgrades;
  let reason=issue;
  if(offline)reason='当前无法连接调度端，请恢复连接后核验。';
  else if(!n.online)reason='设备离线，恢复连接后可核验版本。';
  else if(n.active||n.openCommand||n.delivery?.pending||n.delivery?.blocked)
    reason='等待当前任务、运维操作和结果回传完成。';
  else if(m?.managed&&Array.isArray(m.upgradeVersions)&&!versions.length){
    if(latest&&latest===m.version)reason='已是最新版本';
    else if(blocked)reason=granted?'请核验稳定通道和网关状态':'发现 '+latest+' · 等待升级授权';
    else if(!latest)reason='请核验软件源最新版本';
  }
  return {versions,reason,blocked,latest,granted};
}

function clawSummary(n,choice){
  const m=n.machine,p=m?.upgradeCheck,{latest,granted,reason,versions}=choice;
  const strategy=!m?'待上报':!m.managed?'仅探测':granted?'官方稳定版托管':
    !Array.isArray(m.upgradeVersions)?'待核验':m.upgradeVersions.length?'固定版本':'未开启升级';
  const status=!n.online?'设备离线':!m?'等待设备上报':p?.split?'CLI 与网关版本不一致':
    p?.pending?'待激活或待确认':p&&(!p.healthy||!m.gateway)?'网关异常，请重新核验':
    p&&m.version!==p.cliVersion?'当前版本已变化，请核验':
    (granted&&(!p||!latest)||p&&pool.now-p.checkedAt>7*3600000)?'请核验最新版本':
    latest&&latest===m.version?'已是最新版本':
    reason||'可升级至 '+versions[0];
  return {'当前版本':m?.version||'未知','最新版本':latest||'待核验','升级策略':strategy,'升级状态':status};
}

function clawAdvanced(n){
  const m=n.machine;
  // Older Workers only reported the union. A managed candidate may also be pinned.
  const fixed=m?.fixedUpgradeVersions??(!m?.managedStable?m?.upgradeVersions:null);
  const text=!m?.managed?'未开启受限管理':!fixed?'请在执行机控制台核对':fixed.join('、')||'未设置';
  const mismatch=n.workerVersion&&pool.controllerVersion!==n.workerVersion;
  return `<details class="mgAdvanced" data-node="${esc(n.id)}"><summary>高级设置</summary>
    <small>固定版本授权清单 · ${esc(text)}</small>
    <small>固定版本与稳定版托管独立生效。请在目标 Mac 的「执行机控制台 → 管理与升级 → OpenClaw 升级授权」编辑固定版本。</small>
    <small class="${mismatch?'mgAttention':''}">Worker · ${esc(n.workerVersion||'未上报')}${mismatch?'（'+esc(nodeFilter.workerStatus(n.workerVersion,pool.controllerVersion,pool.workerReleaseVersion))+'）':''}</small>
    ${releaseSummary(n)}</details>`;
}

function showOpenClawChoice(n){
  const choice=openClawChoice(n,!operationOnline());
  const {versions,reason,blocked,granted}=choice;
  if(!reason&&versions.length)return commandEditor([n.id],'upgrade');
  const m=n.machine;
  const values=clawSummary(n,choice);
  const guide=!m?.managed?'在目标 Mac 的「配置执行机.command」开启受限管理后，再核验版本。':
    blocked&&!granted?'在目标 Mac 双击「执行机控制台.command」，进入「OpenClaw 升级授权 → 开启稳定版托管」，核对节点并保存。也可单独授权此版本。完成后点「核验版本」。':
    '核验会读取目标 Mac 的软件源、网关和授权状态。';
  info('OpenClaw 升级 · '+(n.name||n.id),
    (reason===values['升级状态']||reason==='已是最新版本'?'':'<p class="notice">'+esc(reason)+'</p>')+infoRows(values)+clawAdvanced(n)+'<p>'+guide+'</p>'+
    '<div class="tools"><button type="button" id="clawRecheck">核验版本</button>'+
    '<button type="button" id="clawPanelHelp">执行机控制台打开方式</button></div>');
  $('#clawPanelHelp').onclick=()=>workerConsoleGuide(n);
  $('#clawRecheck').disabled=!operationOnline()||!n.online||!m||commandBusy(n,'probe')||!!n.delivery?.blocked;
  $('#clawRecheck').onclick=()=>{
    const current=findNode(n.id);
    if(current?.online&&operationOnline()&&!commandBusy(current,'probe'))commandEditor([n.id],'probe');
  };
}


// Keep the choices separate from the auto-refreshing inventory. A new
// heartbeat must not silently change the devices in an open review.
function clawBatchEligible(n,kind){
  if(!n?.online||!n.machine||n.delivery?.blocked||commandBusy(n,kind))return false;
  if(kind==='probe')return true;
  const m=n.machine;
  return !!(m.managedStable&&m.delegation?.upgrades&&!n.active&&!n.delivery?.pending&&
    clawUpgradeReview([n]).common.includes(m.managedStable));
}

function openClawBatch(panel,kind){
  if(!['upgrade','probe'].includes(kind)||!isAdmin()||!operationOnline()||submitting||operationUnconfirmed())return;
  const owner=pool.user.id,token=activeToken,upgrade=kind==='upgrade',limit=50;
  const session=()=>panel.isConnected&&pool?.user.id===owner&&isAdmin()&&canOpen('management')&&
    operationOnline()&&activeToken===token&&sessionStorage.getItem(tokenKey)===token;
  const identity=n=>JSON.stringify([n.id,n.name,n.machine.fingerprint,pool.enrollmentRefs?.[n.id],
    n.machine.version,upgrade?n.machine.managedStable:null]);
  const candidates=pool.nodes.filter(n=>clawBatchEligible(n,kind));
  if(!candidates.length)return toast('暂无可操作设备，请重新核对版本和设备状态。');
  const known=new Map(candidates.map(n=>[n.id,identity(n)]));
  const groups=new Map();
  for(const n of candidates){
    const v=upgrade?n.machine.managedStable:'';
    if(!groups.has(v))groups.set(v,[]);
    groups.get(v).push(n);
  }
  const versions=[...groups.keys()].sort((a,b)=>clawUpgradeCompare(b,a));
  function review(ids,version){
    function validate(){
      if(!session())throw Error('连接或管理权限已变化，请关闭后重新进入。');
      if(!ids.length||ids.length>limit||ids.some(id=>{
        const n=findNode(id);
        return !clawBatchEligible(n,kind)||known.get(id)!==identity(n)||upgrade&&version!==n.machine.managedStable;
      }))throw Error('设备、授权或版本已变化，请关闭后重新选择。');
    }
    validate();
    const previous=editHandler;
    commandEditor(ids,kind,version);
    if(!editor.open||!editHandler||previous===editHandler)return;
    // Keep the standard editor, confirmation and request receipt. Recheck
    // the original selection for probes too, including a re-enrolled ID.
    const submit=editHandler;
    const guarded=async data=>{
      validate();
      if(data.get('kind')!==kind||upgrade&&data.get('version')!==version)
        throw Error('请保持本批操作和目标版本一致，或关闭后重新选择。');
      if(!await refresh(false)||editHandler!==guarded||!editor.open)
        throw Error('设备状态尚未同步，请刷新后重试。');
      validate();
      return submit(data);
    };
    editHandler=guarded;
    function keepChoice(){
      for(const select of editForm.querySelectorAll('[name=kind],#upTarget')){
        const target=select.name==='kind'?kind:version;
        select.value=target;
        for(const item of select.options)item.disabled=item.value!==target;
        if(!select.value){
          $('#save').disabled=true;
          $('#editError').textContent='此版本已不可用，请关闭后重新选择。';
        }
      }
    }
    keepChoice();
    if(upgrade)$('#arguments').addEventListener('click',event=>{
      if(event.target.closest('#upRefresh'))keepChoice();
    });
  }
  if(!upgrade&&candidates.length<=limit)return review([...known.keys()],'');
  const selected=new Set();
  let version=versions[0],index=0,pageRows=[];
  edit(upgrade?'批量升级 OpenClaw':'批量核验 OpenClaw',`<div class="mgBatchPicker">
    <div class="mgBatchFilters">${upgrade?`<label>目标版本 · ${versions.length} 个可选<select id="mgBatchVersion">${versions.map(v=>
      option(v,v+' · '+groups.get(v).length+' 台')).join('')}</select></label>`:''}
      <label>查找设备<input type="search" id="mgBatchFind" maxlength="100" placeholder="设备名称或节点 ID"></label>
    </div>
    <div class="mgBatchTools">
      <label><input id="mgBatchAll" type="checkbox">全选本页</label>
      <span id="mgBatchStatus" role="status"></span><button type="button" class="simple" id="mgBatchClear">清空选择</button>
    </div>
    <div id="mgBatchRows" role="group" aria-label="可选设备"></div>
    <div id="mgBatchPager"><button type="button" id="mgBatchPrev">上一页</button>
      <span id="mgBatchPage"></span><button type="button" id="mgBatchNext">下一页</button></div>
    <p>${upgrade?'仅列出已托管此稳定版的设备。切换目标版本将清空选择。':'核验只读取设备与软件源信息。'}每批最多 50 台。</p>
    </div>`,'下一步',()=>{
      if(!selected.size)throw Error('请先选择设备。');
      review([...selected],version);
      return false;
    });
  const rows=$('#mgBatchRows'),all=$('#mgBatchAll'),query=$('#mgBatchFind'),clear=$('#mgBatchClear');
  function sync(){
    const count=pageRows.filter(n=>selected.has(n.id)).length;
    all.checked=!!count&&count===pageRows.length;
    all.indeterminate=!!count&&!all.checked;
    all.disabled=!pageRows.length||selected.size-count+pageRows.length>limit;
    for(const el of rows.querySelectorAll('input')){
      el.checked=selected.has(el.value);
      el.disabled=!el.checked&&selected.size>=limit;
    }
    clear.disabled=!selected.size;
    $('#save').disabled=!selected.size;
    $('#mgBatchStatus').textContent='已选 '+selected.size+' 台'+(selected.size>count?' · 其余 '+(selected.size-count)+' 台在本页外':'');
  }
  function render(){
    const search=query.value.trim().toLowerCase();
    const filtered=groups.get(version).filter(n=>[n.id,n.name].some(value=>value?.toLowerCase().includes(search)));
    const pages=Math.ceil(filtered.length/limit);
    pageRows=filtered.slice(index*limit,(index+1)*limit);
    rows.innerHTML=pageRows.map(n=>`<label>
      <input type="checkbox" value="${esc(n.id)}">
      <span><b>${esc(n.name||n.id)}</b>${n.name&&n.name!==n.id?'<small>'+esc(n.id)+'</small>':''}</span>
      <span class="mgBatchBuild">${esc(n.machine.version||'待核验')}${upgrade?' → <strong>'+esc(version)+'</strong>':''}</span>
    </label>`).join('')||'<p>未找到匹配的设备，请调整搜索条件。</p>';
    rows.scrollTop=0;
    $('#mgBatchPager').hidden=pages<2;
    $('#mgBatchPage').textContent=(index+1)+' / '+pages+' · '+filtered.length+' 台';
    $('#mgBatchPrev').disabled=!index;
    $('#mgBatchNext').disabled=index+1>=pages;
    sync();
  }
  function reset(){
    selected.clear();
    if(candidates.length===1)selected.add(candidates[0].id);
    index=0;query.value='';render();
  }
  if(upgrade)$('#mgBatchVersion').onchange=e=>{version=e.target.value;reset()};
  query.oninput=()=>{index=0;render()};
  query.onkeydown=e=>{if(e.key==='Enter')e.preventDefault()};
  rows.onchange=e=>{
    const input=e.target;
    if(input.checked&&selected.size<limit)selected.add(input.value);
    else selected.delete(input.value);
    sync();
  };
  all.onchange=()=>{
    for(const n of pageRows)all.checked?selected.add(n.id):selected.delete(n.id);
    sync();
  };
  clear.onclick=()=>{selected.clear();sync()};
  $('#mgBatchPrev').onclick=()=>{index--;render()};
  $('#mgBatchNext').onclick=()=>{index++;render()};
  reset();
}

function renderManagedVersions(panel){
  if(!panel.querySelector('#wuPanel')){
    update(panel,(pool.demo?'':'<div class="panel mgHelp"><div><h2>软件清单与分阶段升级</h2><p>查看设备软件版本，先升级一台试点机，通过观察后自动继续。</p></div><a href="#management/rollouts">管理发布计划 →</a></div>')+'<section id="wuPanel" class="panel" aria-label="Worker 远程升级"></section><div id="mgClawVersions"></div>');
    panel.syncWorkers=workerReleaseControls(panel.querySelector('#wuPanel'));
  }
  panel.syncWorkers();
  const offline=!$('#warning').hidden;
  const probeCount=pool.nodes.filter(n=>clawBatchEligible(n,'probe')).length;
  const upgradeCount=pool.nodes.filter(n=>clawBatchEligible(n,'upgrade')).length;
  function row(n){
    const choice=openClawChoice(n,offline);
    const {reason,blocked,granted}=choice;
    const fields=Object.entries(clawSummary(n,choice)).map(([label,value])=>
      `<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`).join('');
    return `<article class="mgRow">
      <div><a href="#nodes/${esc(n.id)}">${esc(n.name||n.id)}</a>
        <small>${esc(n.name?n.id+' · ':'')}${esc(transportLabel(n))}</small></div>
      <dl class="mgClawSummary">${fields}</dl>
      ${clawAdvanced(n)}
      <div class="mgControls"><a href="#nodes/${esc(n.id)}/commands">记录</a>
        <button type="button" data-probe-version="${esc(n.id)}" ${offline||!n.online||!n.machine||commandBusy(n,'probe')||n.delivery?.blocked?'disabled':''}>核验版本</button>
        <button type="button" data-upgrade-node="${esc(n.id)}" class="${reason?'':'primary'}">${!reason?'选择版本升级':blocked&&!granted?'查看升级授权':'查看升级详情'}</button></div>
    </article>`;
  }
  const expanded=new Set([...panel.querySelectorAll('.mgAdvanced[open]')].map(d=>d.dataset.node));
  update(panel.querySelector('#mgClawVersions'),`<section class="mgHelp panel"><div><h2>OpenClaw 升级授权</h2>
    <p>首次在 Mac 的「执行机控制台 → 管理与升级 → OpenClaw 升级授权」选择「开启稳定版托管」，核对节点后保存。若设备仅可探测，请先用「配置执行机.command」开启受限管理。</p>
    <p>托管后每 6 小时检查官方稳定版，也可手动核验并按版本分批升级。升级前会显示设备和版本，确认后才执行。</p>
    <div class="mgBatchActions">
      <button type="button" data-claw-batch="upgrade" class="primary" ${offline||!upgradeCount?'disabled':''}>批量升级 · ${upgradeCount} 台</button>
      <button type="button" data-claw-batch="probe" ${offline||!probeCount?'disabled':''}>批量核验 · ${probeCount} 台</button>
    </div></div>
    <a href="https://github.com/openclaw/openclaw/releases" target="_blank" rel="noopener noreferrer">官方版本记录 ↗</a></section>
    <section class="mgVersions panel"><div class="mgHead"><h2>设备版本 · ${pool.nodes.length}</h2>
      <a href="#nodes">批量选择设备 ${icon('next')}</a></div>
      <p>调度端 ${controllerBuild()} · 「核验版本」只读取设备信息。升级期间网关可能短暂中断，最多等待 30 分钟回执。请先核验，再决定是否升级。</p>
      ${pool.nodes.map(row).join('')||'<p>暂无已接入的设备。</p>'}</section>`);
  for(const d of panel.querySelectorAll('.mgAdvanced'))d.open=expanded.has(d.dataset.node);
  panel.onclick=e=>{
    const batch=e.target.closest('[data-claw-batch]');
    if(batch){
      if(panel.isConnected&&panel.contains(batch)&&!batch.disabled&&activeToken===sessionStorage.getItem(tokenKey))
        openClawBatch(panel,batch.dataset.clawBatch);
      return;
    }
    const probe=e.target.closest('[data-probe-version]')?.dataset.probeVersion;
    if(probe){
      const node=findNode(probe);
      if(panel.isConnected&&isAdmin()&&node?.online&&node.machine&&!commandBusy(node,'probe')&&
        $('#warning').hidden&&activeToken===sessionStorage.getItem(tokenKey))commandEditor([probe],'probe');
      return;
    }
    const id=e.target.closest('[data-upgrade-node]')?.dataset.upgradeNode;
    const n=id&&findNode(id);
    if(!n||!panel.isConnected||!canOpen('management')||!isAdmin()||activeToken!==sessionStorage.getItem(tokenKey))return;
    showOpenClawChoice(n);
  };
}

// The node list clears its selection on navigation. Carry just the IDs to
// the next admin view; never persist the choice or submit on navigation.
let workerSelection=null;
function openWorkerUpdates(ids){
  if(!pool||!isAdmin()||pool.demo||!operationOnline())return;
  workerSelection={owner:pool.user.id,ids};
  location.hash='management/versions';
}

function workerReleaseControls(host){
  const owner=pool.user.id,token=activeToken,hash=location.hash;
  const selected=new Set(workerSelection?.owner===owner?workerSelection.ids:[]);
  const promoted=new Set(selected);
  workerSelection=null;
  const current=()=>host.isConnected&&location.hash===hash&&pool?.user?.id===owner&&
    isAdmin()&&!pool.demo&&activeToken===token&&token===sessionStorage.getItem(tokenKey);
  const reasons={
    source:'源码或 npm 安装，请通过原安装方式更新',
    platform:'远程升级需要 macOS',service:'请安装并使用 Worker 登录自启服务',
    disabled:'请在执行机上授权远程升级',outbox:'请先启用结果补传',
    storage:'请检查本机升级目录和权限',activating:'新版本正在核验'
  };
  let release=null,reading=false,nextRead=0,shown=[];
  const parts=nodeFilter.workerParts;
  const ready=()=>!!parts(release?.version)&&/^[0-9a-f]{64}$/.test(release?.sha256);
  const issue=n=>{
    if(!n)return '设备已移出清单';
    if(!n.online)return '离线，等待新心跳';
    if(n.mock)return '模拟节点无法升级';
    if(n.setupPending)return '请先确认接入配置';
    if(n.openCommand)return '运维操作'+(commandStates[n.openCommand.status]||'待处理');
    if(n.machine?.power?.pendingPower)return '已有电源计划';
    if(n.maintenance)return '设备正在维护';
    const capability=n.machine?.workerUpdate;
    if(capability?.protocol!==1)return '旧版或未上报能力，请在本机首次启用';
    if(!capability.enabled)return reasons[capability.reason]||'未授权远程升级';
    if(!parts(n.workerVersion))return '当前版本未确认';
    if(!ready())return '暂无已验签的升级包';
    const diff=nodeFilter.compareWorker(n.workerVersion,release.version);
    if(diff===0)return n.workerVersion===pool.controllerVersion?'与已验签包及调度端一致':
      nodeFilter.workerStatus(n.workerVersion,pool.controllerVersion,release.version);
    if(diff>0)return '本机版本更高，跳过降级';
    if(!n.delivery||n.delivery.fault||n.delivery.blocked)return '请检查结果补传队列';
    return '';
  };
  host.innerHTML=`<div class="mgHead">
    <h2>Worker 远程升级</h2>
    <div class="mgControls"><a href="#operationBatches">运维批次 ${icon('next')}</a>
      <button type="button" id="wuRefresh">${icon('refresh')}检查更新</button></div></div>
    <div class="wuSource" role="status"></div>
    <p>独立安装的 Worker 升级时暂存新包，核验成功后替换旧包。原始启动文件保留，正常升级不会逐版累积。手动下载的安装包、日志和备份另行管理。</p>
    <p>回执超时后会继续核对新心跳。旧版本可单台重新推送。已启用签名运行副本的新版 Worker 可修复同一版本。恢复接单需单独确认。</p>
    <details class="wuGuide"><summary>如何首次启用或关闭 Worker 远程升级？</summary>
      <p>旧版无法接收升级指令。请在调度端暂停目标 Mac 接单并等待任务、运维与补传结束。下载并核对
        <a href="https://github.com/HappyStupidChild/clawpool/releases/download/v1.0.0-rc.117/ClawPool-Worker-Bootstrap.zip" target="_blank" rel="noopener noreferrer">首次启用包 ↗</a>，
        在目标 Mac 单独解压，双击「启用远程升级.command」，核对原登录服务及节点并授权。确认新版心跳后恢复接单。无需重新登记。</p>
      <p>原安装目录为 rc.67 及以上的独立包升级到 rc.70 后会同步本机控制台。若设备提示面板未同步，请按以上步骤修复。原有权限保持不变。</p>
      <p>新版独立安装包可在「执行机控制台.command → Worker 远程升级」允许或关闭授权。源码和 npm 安装请沿用原更新方式。OpenClaw 升级授权单独管理。</p>
    </details>
    <div class="wuTools">
      <input type="search" maxlength="128" placeholder="搜索设备名、ID 或版本" aria-label="搜索 Worker 设备名、ID 或版本">
      <button type="button" id="wuSelect">勾选可升级</button><button type="button" id="wuClear" class="simple">清空</button>
      <button type="button" class="primary" id="wuSubmit">升级所选</button>
    </div>
    <p id="wuCount" role="status"></p>
    <div id="wuRows" data-scroll-key="worker-fleet"></div>`;
  const query=host.querySelector('input[type=search]'),rows=$('#wuRows');
  const display=n=>agentWithId(n.name,n.id);
  const selectedNodes=()=>[...selected].map(findNode);
  function render(){
    if(!current())return;
    const offline=!operationOnline();
    const checking=!!release?.checking;
    const behind=nodeFilter.compareWorker(release?.version,pool.controllerVersion)===-1;
    const source=release?.source==='local'?'本地签名包':'GitHub Release';
    const message=ready()?`已验签 · 目标 ${esc(release.version)} · ${source}`:
      checking||reading?'正在读取升级包…':'暂无已验签的升级包';
    update(host.querySelector('.wuSource'),`<strong>${message}</strong>
      <span>${checking?'正在检查更新…':release?.checkedAt?'上次检查 · '+date(release.checkedAt):'调度端自动检查'}</span>
      ${behind?`<p>已验签包低于调度端 ${esc(pool.controllerVersion)}。与此包一致的设备仍可能有更新，请点「检查更新」核对同版标签。</p>`:''}
      ${release?.error?`<p>${esc(release.error)}${ready()?' · 仍可使用上次验签通过的版本。':''}</p>`:''}`);
    $('#wuRefresh').disabled=reading||checking||offline;
    const needle=query.value.trim().toLowerCase();
    const items=pool.nodes.map(n=>({n,why:issue(n)}));
    if(promoted.size)items.sort((a,b)=>Number(promoted.has(b.n.id))-Number(promoted.has(a.n.id)));
    shown=items.filter(({n})=>[n.name,n.id,n.workerVersion].some(v=>v?.toLowerCase().includes(needle)));
    const valid=shown.filter(x=>!x.why),blocked=selectedNodes().filter(issue);
    const hidden=selected.size-shown.filter(({n})=>selected.has(n.id)).length;
    const latest=new Map();
    for(const c of pool.commands)if(c.kind==='worker.update'&&!latest.has(c.node))latest.set(c.node,c);
    $('#wuSelect').disabled=offline||selected.size>=50||!valid.some(({n})=>!selected.has(n.id));
    $('#wuClear').disabled=!selected.size;
    $('#wuSubmit').disabled=offline||!selected.size||!!blocked.length||checking||!ready();
    $('#wuSubmit').textContent='升级所选'+(selected.size?' · '+selected.size:'');
    $('#wuCount').textContent=`显示 ${shown.length} 台 · 可升级 ${valid.length} 台 · 已选 ${selected.size} / 50 台`+
      (hidden?'（含未显示的 '+hidden+' 台）':'')+(blocked.length?' · 有 '+blocked.length+' 台暂不可升级，请移出选择或清空重选。':'');
    const focus=document.activeElement||document.body;
    const key=focus.dataset.wuPick?'wuPick':'wuSingle',id=focus.dataset[key];
    const scroll=rows.scrollTop;
    update(rows,shown.map(({n,why})=>{
      const picked=selected.has(n.id),last=latest.get(n.id),fix=recovery(n,last);
      const access=n.machine?.workerUpdate?.access;
      const verified=last&&n.online&&n.machine?.workerUpdate?.verifiedOperation===last.id;
      const stage=last?.status==='running'&&last.message?last.message:
        last?.status==='review'&&n.workerVersion===last.args?.version?'已上报目标版本，仍需核对该次安装回执':
        n.paused&&!n.maintenance?'已暂停接单，请核对后恢复':'';
      const grant=access&&access.expiresAt>pool.now&&access.operation===last?.id&&
        ({applied:'已按本机委托启用最高管理权限',covered:'本机已具备所选管理权限',pending:'最高管理权限待执行端确认',sent:'等待执行端接收权限申请',accepted:'执行端已确认权限申请',declined:'执行端已拒绝权限申请'})[access.decision];
      return `<article class="wuRow" data-worker="${esc(n.id)}">
        <label><input type="checkbox" data-wu-pick="${esc(n.id)}" ${picked?'checked':''}
          ${!picked&&(why||offline||selected.size>=50)?'disabled':''}>
          <span><b>${esc(n.name||n.id)}</b><small>${esc((n.name?n.id+' · ':'')+(n.workerVersion||'版本未上报'))}</small></span></label>
        <div><span class="${why?'':'wuAvailable'}">${esc(why||(n.active||n.delivery?.pending?'可升级 · 轮到时先排空':'可升级'))}</span>
          ${n.machine?.workerUpdate?.delegated?'<small>已委托 · 升级时可直接应用权限</small>':''}
          ${last?`<small>最近升级 · ${esc(last.args?.version)} · ${verified?'原回执超时，当前已核验':esc(commandStates[last.status])}</small>`:''}
          ${stage?'<small class="mgAttention">'+esc(stage)+'</small>':''}${grant?'<small>'+esc(grant)+'</small>':''}</div>
        <div class="mgControls"><a href="#nodes/${esc(n.id)}/commands">记录</a>
          ${fix?`<button type="button" data-wu-fix="${esc(n.id)}" aria-label="${fix.label} Worker · ${esc(display(n))}"
            ${offline||checking?'disabled':''}>${fix.label}</button>`:`<button type="button" data-wu-single="${esc(n.id)}" aria-label="升级 Worker · ${esc(display(n))}"
            ${why||offline||checking?'disabled':''}>升级</button>`}</div></article>`;
    }).join('')||'<p>没有匹配的设备。</p>');
    rows.scrollTop=scroll;
    if(id&&!focus.isConnected)[...rows.querySelectorAll('input,button')].find(el=>el.dataset[key]===id)?.focus({preventScroll:true});
  }

  async function load(check){
    if(!current()||!operationOnline()||reading)return;
    reading=true;
    render();
    try{
      release=await request(check?'worker-releases/check':'worker-releases',check?{}:undefined);
    }catch{
      release={error:'读取升级包失败，请核对调度端连接后重新检查。'};
    }finally{
      reading=false;
      // The normal 3-second state refresh calls sync. Fetch locally cached
      // metadata more often only during a manual or scheduled check.
      nextRead=Date.now()+(release?.checking?1500:30000);
      render();
    }
  }
  // A second push always has a new request ID. Never reuse a queued or
  // running installer. Repair is an explicit single-device decision only.
  function recovery(n,last){
    const cap=n?.machine?.workerUpdate;
    if(!n?.online||n.mock||n.setupPending||n.active||!ready()||!cap?.enabled||
       n.machine?.power?.pendingPower||!n.delivery||n.delivery.pending||n.delivery.blocked||n.delivery.fault)return;
    const same=n.workerVersion===release.version,upgrade=nodeFilter.compareWorker(n.workerVersion,release.version)===-1;
    if(!upgrade&&!(same&&cap.repair))return;
    const reviewing=last?.status==='review'&&last.message==='没有收到执行结果，请人工核查'&&
      n.paused&&n.openCommand?.id===last.id;
    if(!reviewing&&(n.maintenance||n.openCommand))return;
    const retry=reviewing||last?.status==='failed'&&last.args?.version===release.version&&cap.verifiedOperation!==last.id;
    if(!same&&!retry)return;
    if(retry&&!(last.args.version===release.version?last.args.sha256===release.sha256:
        nodeFilter.compareWorker(last.args.version,release.version)===-1))return;
    return {label:same?'同版修复':'重新推送',...(same?{repair:true}:{}),...(retry?{retryOf:last.id}:{}),reviewing:!!reviewing};
  }
  const latestUpdate=id=>pool.commands.find(c=>c.kind==='worker.update'&&c.node===id);
  function review(ids,fix){
    if(!current()||!operationOnline()||!ready()||release.checking||!ids.length||
       ids.length>50||submitting||operationUnconfirmed())return;
    const members=ids.map(findNode);
    const eligible=nodes=>fix?nodes.length===1&&JSON.stringify(recovery(nodes[0],latestUpdate(ids[0])))===JSON.stringify(fix):
      !nodes.some(issue);
    if(!eligible(members))return render();
    const {version,sha256}=release;
    const identity=nodes=>JSON.stringify(nodes.map(n=>[n.id,n.name,n.workerVersion,n.machine?.managed,n.paused,
      n.machine?.fingerprint,n.machine?.workerUpdate?.delegated,pool.enrollmentRefs?.[n.id]]));
    const signature=identity(members),canRequest=members.every(n=>n.machine?.managed)&&
      nodeFilter.compareWorker(version,'1.0.0-rc.116')>=0;
    const auto=canRequest&&nodeFilter.compareWorker(version,'1.0.0-rc.117')>=0;
    const delegated=members.filter(n=>n.machine?.workerUpdate?.delegated).length;
    const action=fix?.label||'升级';
    edit('确认'+action+' Worker',`<p>目标 <strong>${esc(version)}</strong> · 共 ${ids.length} 台。任务和结果排空后会重启 Worker 并核验新心跳。</p>
      ${fix?.repair?'<p class="notice">只重建已生效的同版运行副本。执行机将核对签名和原包摘要，不会降级或覆盖原安装目录。</p>':''}
      ${fix?.retryOf?`<p class="notice">原操作 ${esc(fix.retryOf)}。请先核对设备没有正在安装的更新。${fix.reviewing?'将关闭该条超时记录并单独推送。':''}已暂停的设备仍需手动恢复，原批次不会重启。</p>`:''}
      <ul class="upInventory" tabindex="0" aria-label="Worker 升级顺序">${members.map((n,i)=>
        `<li><strong>${i+1}. ${esc(display(n))}</strong><span>${esc(n.workerVersion)}${!i&&ids.length>1?' · 首台验证':''}${auto&&n.machine?.workerUpdate?.delegated?' · 已委托':''}</span></li>`).join('')}</ul>
      ${ids.length>1?'<p class="notice">先升级首台，核验成功后再继续，最多 3 台同时升级。失败、取消或超时会取消本批尚未下发的升级。</p>':''}
      <section class="wuAccess"><label class="tick"><input type="checkbox" name="requestFullAccess" ${canRequest?'':'disabled'}>${auto?'同时启用最高管理权限':'同时申请最高管理权限'}</label>
        ${auto?`<small>默认保留原设置。已报告委托 ${delegated} / ${ids.length} 台。勾选后，升级核验通过的已委托设备直接生效，权限已齐备的设备无需重复确认。其他设备须在 24 小时内本机确认。</small>
        <small>范围包括智能体托管、远程运维、运行参数、防休眠和磁盘读取与新增。可通过企业设备管理批量预置委托，或在执行机「Worker 远程升级」中开启。</small>`:`
        <small>默认保留现有设置。${canRequest?'新版启动核验成功后，机主可在 24 小时内打开执行机控制台，核对并一次确认管理、远程运维、设备配置和磁盘读写范围。':'仅适用于已开启受限管理的设备及 rc.116 以上目标包。'}</small>`}
        <small>不自动授予系统权限、电源操作或凭据访问。新接入设备默认每小时更新位置和参考地址。已有设置保持不变。</small></section>
      <details><summary>已验签的安装包 SHA-256</summary><code>${esc(sha256)}</code></details>`,
      fix?'确认'+action:ids.length>1?'确认批量升级':'确认升级',async form=>{
        if(!current()||!operationOnline()||!ready()||release.checking||release.version!==version||
          release.sha256!==sha256)throw Error('连接或升级包发生变化，请关闭后重新检查。');
        const now=ids.map(findNode);
        if(!eligible(now)||signature!==identity(now))throw Error('设备、授权或当前版本发生变化，请关闭后重新选择。');
        const args={version,sha256};
        if(fix?.retryOf)args.retryOf=fix.retryOf;
        if(fix?.repair)args.repair=true;
        if(canRequest&&form.has('requestFullAccess')){
          args.requestFullAccess=true;
          if(auto)args.applyDelegated=true;
        }
        const result=await submitOperation({kind:'worker.update',nodes:ids,args});
        if(result&&current()){
          openOperationBatch(result.batchId);
          return '已提交 '+ids.length+' 台 Worker '+action+'，请在批次中查看核验结果。';
        }
      });
  }
  query.oninput=()=>{rows.scrollTop=0;render()};
  $('#wuRefresh').onclick=()=>void load(true);
  $('#wuSelect').onclick=()=>{
    for(const {n} of shown)if(selected.size<50&&!issue(n))selected.add(n.id);
    render();
  };
  $('#wuClear').onclick=()=>{selected.clear();render()};
  $('#wuSubmit').onclick=()=>review([...selected]);
  rows.onchange=e=>{
    const id=e.target.dataset.wuPick;
    if(!id)return;
    if(!e.target.checked)selected.delete(id);
    else if(selected.size<50&&!issue(findNode(id)))selected.add(id);
    render();
  };
  rows.onclick=e=>{
    const retry=e.target.closest('[data-wu-fix]')?.dataset.wuFix;
    if(retry){
      const fix=recovery(findNode(retry),latestUpdate(retry));
      if(fix)review([retry],fix);else render();
      return;
    }
    const id=e.target.closest('[data-wu-single]')?.dataset.wuSingle;
    if(id)review([id]);
  };
  return function sync(){
    if(current()&&operationOnline()&&!reading&&Date.now()>=nextRead)void load(false);
    else render();
  };
}

function renderAvailability(panel){
  const ha=pool.ha;
  if(!ha||!isAdmin())return;
  const seen=ts=>ts?new Date(ts).toLocaleString('zh-CN',{hour12:false}):'暂无';
  const offline=!operationOnline();
  const count=ha.members.filter(m=>m.recent&&m.node!==ha.owner).length;
  update(panel,`<section class="panel dcSection" id="haStatus">
    <div class="dcLine"><h2>调度主备</h2><b>PostgreSQL · ${esc(ha.cluster)}</b></div>
    <p role="status">${offline?'已离线，以下为上次读取的状态。':count?'统一入口由当前主节点服务。备用节点争取下一任期前会核对集群配置。':'没有近期在线的备用节点。请检查其他调度实例和数据库连接。'}</p>
    <div class="haStats">
      <div><small>当前主节点</small><strong>${esc(ha.owner)}</strong></div>
      <div><small>主节点任期</small><strong>第 ${esc(ha.epoch)} 任</strong></div>
      <div><small>上批提交用时</small><strong>${esc(ha.latency)} ms</strong></div>
      <div><small>共享工作库</small><strong>${formatSize(ha.size)}</strong></div>
    </div>
    <p>最近提交 #${esc(ha.revision)} · ${seen(ha.committed)}</p>
    <h3>调度节点</h3>
    ${ha.members.map(m=>`<article class="dcLine"><div><b>${esc(m.node)} · ${m.node===ha.owner?'主节点':m.recent?'备用节点':'最近未报到'}</b>
      <small>最近报到 ${seen(m.seen)}</small></div>
      ${m.node!==ha.owner?'<button data-ha="'+esc(m.node)+'" '+(!m.recent||offline||ha.busy?'disabled':'')+'>切换到此节点</button>':''}</article>`).join('')}
    <p>${ha.busy?'请先排空任务、工作流、运维和恢复演练。':'计划切换前请先停止新的派单。'}近期报到只表示能连接共享库，接管还需校验数据完整性。</p>
    <h3>最近任期</h3>
    ${ha.history.map(r=>`<article class="dcLine"><div><b>第 ${esc(r.epoch)} 任 · ${esc(r.owner)}</b><small>${seen(r.started)} · 从提交 #${esc(r.revision)} 载入</small></div>
      <span>${r.actor?esc(r.actor)+' 指定 '+esc(r.requested)+(r.owner===r.requested?'':' · 已改选'):r.epoch==='1'?'首次选主':'自动选主'}</span></article>`).join('')}
    <p>任期记录表示已取得数据库锁。以实际健康检查和设备心跳确认接管结果。</p>
  </section>`);
  panel.onclick=e=>{
    const b=e.target.closest('[data-ha]');
    if(!b||b.disabled||!operationOnline())return;
    const target=b.dataset.ha,token=activeToken,actor=pool.user.id;
    edit('计划切换调度端',`<p>主节点 ${esc(ha.owner)} → ${esc(target)}，当前第 ${esc(ha.epoch)} 任。提交后入口短暂中断，指定节点优先接管 10 秒，超时由在线节点重新选主。请核对新任期和设备心跳。</p>
      <label>输入备用节点名称 ${esc(target)} 确认<input name="confirm" required autocomplete="off"></label>`,
    '确认切换',async f=>{
      if(!panel.isConnected||!operationOnline()||activeToken!==token||pool.user.id!==actor||ha.epoch!==pool.ha?.epoch)
        throw Error('会话或任期已变化，请刷新后重新核对');
      const confirm=f.get('confirm');
      if(confirm!==target)throw Error('备用节点名称不一致');
      try{await request('ha/handoff',{target,epoch:ha.epoch,confirm});}
      catch{throw Error('未收到切换确认，请刷新核对当前任期和运行任务，勿重复提交');}
      return '已申请切换，等待新主节点上线';
    });
  };
}
