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
    <p>空闲 30 分钟后页面会失效，重新双击文件即可。关闭控制台不影响已启动的 Worker。</p>`);
}

function renderManagement(){
  const tabIcons={home:'home',services:'events',backups:'backupIcon',versions:'updateIcon',
    notifications:'bell',dispatch:'controls',storage:'file'};
  if(page!=='management'||!canOpen('management'))return;
  const tabs={home:'管理概览',dispatch:'调度策略',storage:'存储配额',services:'服务体检',backups:'调度端备份',versions:'版本与升级',notifications:'通知设置'};
  const key=location.hash.split('/')[1];
  const tab=Object.hasOwn(tabs,key)?key:'home';
  const identity=JSON.stringify([tab,pool.user.id]);
  let panel=$('#managementPanel');
  if(!panel||panel.dataset.view!==identity){
    update($('#content'),`<div id="mgCenter">
      <div class="mgTabs" role="navigation" aria-label="管理中心">${Object.entries(tabs).map(([id,title])=>
        `<a href="#management${id==='home'?'':'/'+id}"${id===tab?' aria-current="page"':''}>${icon(tabIcons[id]||'settingsGear')}${title}</a>`).join('')}</div>
      <div id="managementPanel" data-view="${esc(identity)}"></div></div>`);
    panel=$('#managementPanel');
  }
  if(tab==='dispatch'||tab==='storage')return renderResourcePolicy(panel,tab);
  if(tab==='services')return renderManagedServices(panel);
  if(tab==='backups')return renderManagedBackups(panel);
  if(tab==='versions')return renderManagedVersions(panel);
  return renderManagementLinks(panel,tab);
}

function renderManagementLinks(panel,tab){
  const offline=!$('#warning').hidden;
  const features=new Map(quickFeatures().map(f=>[f.id,f]));
  const groups=tab==='notifications'?
    [['手机通知',['followNotices','outageNotices','approvalNotices','expiryNotices']]]:
    [['调度端',['mgDispatch','mgStorage','mgServices','certificates','mgBackups','mgVersions','mgNotices','endpoints']],
     ['设备接入与运维',['workerConsole','pendingEnrollments','batches','connections','blueprints','readiness','trialCoverage','operationBatches','load','coverage']],
     ['权限与用量',['users','orgDepartments','orgPositions','apps','appOrders','pricing','budgets','audit']]];
  const intro=tab==='notifications'?'分别配置当前账号的提醒内容和接收方式，打开设置不会发送通知。':
    `当前调度端 ${esc(pool.controllerVersion||'版本待确认')} · ${pool.nodes.filter(n=>n.online).length} / ${pool.nodes.length} 台设备在线`;
  function entry({id,icon:glyph,title,subtitle}){
    const element=`<span class="mgGlyph">${icon(glyph)}</span><span><b>${esc(title)}</b><small>${esc(subtitle)}</small></span>${icon('next')}`;
    return `<button type="button" class="mgLink" data-manage="${id}" ${offline?'disabled':''}>${element}</button>`;
  }
  const policy=pool.outagePolicy;
  const threshold=tab==='notifications'&&isAdmin()&&!pool.demo&&policy?`<section class="mgHelp panel">
    <div><h2>离线告警阈值 · ${esc(policy.minutes)} 分钟</h2>
    <p>全局设置，适用于所有设备。调度器重启后先等待相同时长再记录新中断。派单仍要求 20 秒内收到有效心跳。</p></div>
    <button type="button" id="outagePolicyEdit" ${offline?'disabled':''}>调整阈值</button></section>`:'';
  update(panel,`<p class="mgIntro">${intro}</p>`+threshold+groups.map(([title,ids])=>
    `<section class="mgGroup"><h2>${title}</h2><div class="mgItems">${ids.map(id=>features.get(id)).filter(Boolean).map(entry).join('')}</div></section>`
  ).join(''));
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

function renderManagedVersions(panel){
  const offline=!$('#warning').hidden;
  function row(n){
    const m=n.machine, {issue,versions}=clawUpgradeReview([n]).items[0];
    const granted=m?.upgradeVersions;
    const busy=offline||!n.online||n.active||n.openCommand||n.delivery?.pending||n.delivery?.blocked;
    const mismatch=n.workerVersion&&pool.controllerVersion!==n.workerVersion;
    return `<article class="mgRow">
      <div><a href="#nodes/${esc(n.id)}">${esc(n.name||n.id)}</a>
        <small>${esc(n.name?n.id+' · ':'')}${esc(transportLabel(n))}</small></div>
      <div><span>OpenClaw · ${esc(m?.version||'未知')}</span>
        <small class="${mismatch?'mgAttention':''}">Worker · ${esc(n.workerVersion||'未上报')}${mismatch?'（与调度端不同）':''}</small>${releaseSummary(n)}</div>
      <div><span>${esc(issue||'可升级到 '+versions.join('、'))}</span>
        ${granted?.length?`<small>已授权 · ${esc(granted.join('、'))}</small>`:''}</div>
      <div class="mgControls"><a href="#nodes/${esc(n.id)}/commands">记录</a>
        <button type="button" data-probe-version="${esc(n.id)}" ${offline||!n.online||!m||commandBusy(n,'probe')||n.delivery?.blocked?'disabled':''}>核验版本</button>
        <button type="button" data-upgrade-node="${esc(n.id)}" ${issue||busy?'disabled':''}>${!n.online?'离线':busy?'暂不可用':'选择版本'}</button></div>
    </article>`;
  }
  update(panel,`<section class="mgHelp panel"><div><h2>OpenClaw 升级授权</h2>
    <p>在目标 Mac 双击「执行机控制台.command」，进入「OpenClaw 升级授权」编辑固定版本。首次启用受控管理请用「配置执行机.command」选择「启用或调整管理授权」。</p>
    <p>排空任务和待补传结果后重载 Worker。设备将重新上报 <code>WORKER_UPGRADES</code>。旧版未上报名单时，请先更新执行机程序。版本列表只表示本机许可，不代表软件包当前可下载。</p></div>
    <a href="https://github.com/openclaw/openclaw/releases" target="_blank" rel="noopener noreferrer">官方版本记录 ↗</a></section>
    <section class="mgVersions panel"><div class="mgHead"><h2>设备版本 · ${pool.nodes.length}</h2>
      <a href="#nodes">批量选择设备 ${icon('next')}</a></div>
      <p>调度端 ${esc(pool.controllerVersion)} · 「核验版本」只读取设备信息。升级期间网关可能短暂中断，最多等待 30 分钟回执。请先核验，再决定是否升级。</p>
      ${pool.nodes.map(row).join('')||'<p>暂无已接入的设备。</p>'}</section>`);
  panel.onclick=e=>{
    const probe=e.target.closest('[data-probe-version]')?.dataset.probeVersion;
    if(probe){
      const node=findNode(probe);
      if(panel.isConnected&&isAdmin()&&node?.online&&node.machine&&!commandBusy(node,'probe')&&
        $('#warning').hidden&&activeToken===sessionStorage.getItem(tokenKey))commandEditor([probe],'probe');
      return;
    }
    const id=e.target.closest('[data-upgrade-node]')?.dataset.upgradeNode;
    const n=id&&findNode(id);
    if(!n||!panel.isConnected||!canOpen('management')||!$('#warning').hidden||!n.online||n.active||
      n.openCommand||!allowedUpgrades(n).length||activeToken!==sessionStorage.getItem(tokenKey))return;
    commandEditor([id],'upgrade');
  };
}
