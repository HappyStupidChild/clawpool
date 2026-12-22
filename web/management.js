'use strict';

function transportLabel(node){
  const m=node.machine;
  const label=({'worker-lan':'私网 HTTPS · 9443',loopback:'本机回环 HTTP',
    'loopback-tls':'本机回环 HTTPS','private-tls':'私网 HTTPS',https:'HTTPS'})[m?.transport];
  if(!label)return '待确认';
  return (node.online?'':'上次 · ')+label+(m.transportInferred?'（推断）':'');
}
function transportNote(n){
  const m=n.machine;
  if(!m?.transport)return '尚无可识别的接入信息，请等待新心跳或更新 Worker。';
  const source=m.transportInferred?'根据最近一次心跳的请求信息推断，入口可能受代理转发影响。':'来自 Worker 最近一次成功的心跳。';
  if(m.transport==='loopback')return source+'该连接使用本机 HTTP 回环地址，不使用局域网入口证书。';
  if(m.transport==='worker-lan')return source+'通过该入口的设备共用服务端证书，每台设备单独认证。';
  return source+'HTTPS 使用对应入口的服务端证书，仅凭地址无法判断是否经过 VPN。';
}
function certificateAccessSummary(){
  const linked=pool.nodes.filter(n=>n.machine?.transport==='worker-lan');
  const inferred=linked.filter(n=>n.machine.transportInferred).length;
  const online=linked.filter(n=>n.online).length;
  return `<section class="panel mgCert"><div><h2>使用此入口的设备</h2>
    <p>连接同一入口的设备共用服务端证书，各自使用独立的 Worker 凭据。本机 HTTP 回环和其他 HTTPS 入口单独统计。</p>
    <p>按最近一次心跳识别，含 ${inferred} 台根据请求信息推断的设备。${linked.length>8?'下方显示前 8 台。':''}</p></div>
    <div><strong>${online} 台在线 · 共 ${linked.length} 台</strong><div class="tools">${linked.slice(0,8).map(n=>
      `<a href="#nodes/${esc(n.id)}/enrollment">${esc(n.id)}${n.online?'':'（离线）'}</a>`).join('')}</div></div></section>`;
}

function renderManagement(){
  if(page!=='management'||!canOpen('management'))return;
  const tabs={home:'管理概览',services:'服务体检',backups:'调度端备份',versions:'版本与升级',notifications:'通知设置'};
  const key=location.hash.split('/')[1];
  const tab=Object.hasOwn(tabs,key)?key:'home';
  const identity=JSON.stringify([tab,pool.user.id]);
  let panel=$('#managementPanel');
  if(!panel||panel.dataset.view!==identity){
    update($('#content'),`<div id="mgCenter">
      <div class="mgTabs" role="navigation" aria-label="管理中心">${Object.entries(tabs).map(([id,title])=>
        `<a href="#management${id==='home'?'':'/'+id}"${id===tab?' aria-current="page"':''}>${title}</a>`).join('')}</div>
      <div id="managementPanel" data-view="${esc(identity)}"></div></div>`);
    panel=$('#managementPanel');
  }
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
    [['调度端',['mgServices','certificates','mgBackups','mgVersions','mgNotices','endpoints']],
     ['设备接入与运维',['pendingEnrollments','batches','connections','blueprints','readiness','trialCoverage','operationBatches','load','coverage']],
     ['权限与用量',['users','orgDepartments','orgPositions','apps','appOrders','pricing','budgets','audit']]];
  const intro=tab==='notifications'?'分别配置当前账号的提醒内容和接收方式，打开设置不会发送通知。':
    `当前调度端 ${esc(pool.controllerVersion||'版本待确认')} · ${pool.nodes.filter(n=>n.online).length} / ${pool.nodes.length} 台设备在线`;
  function entry({id,icon:glyph,title,subtitle}){
    const element=`<span class="mgGlyph">${icon(glyph)}</span><span><b>${esc(title)}</b><small>${esc(subtitle)}</small></span>${icon('next')}`;
    return `<button type="button" class="mgLink" data-manage="${id}" ${offline?'disabled':''}>${element}</button>`;
  }
  update(panel,`<p class="mgIntro">${intro}</p>`+groups.map(([title,ids])=>
    `<section class="mgGroup"><h2>${title}</h2><div class="mgItems">${ids.map(id=>features.get(id)).filter(Boolean).map(entry).join('')}</div></section>`
  ).join(''));
  panel.onclick=e=>{
    const id=e.target.closest('[data-manage]')?.dataset.manage;
    if(id&&features.has(id)&&panel.isConnected&&canOpen('management'))quickVisit({kind:'feature',id});
  };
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
        <small class="${mismatch?'mgAttention':''}">Worker · ${esc(n.workerVersion||'未上报')}${mismatch?'（与调度端不同）':''}</small></div>
      <div><span>${esc(issue||'可升级到 '+versions.join('、'))}</span>
        ${granted?.length?`<small>已授权 · ${esc(granted.join('、'))}</small>`:''}</div>
      <div class="mgControls"><a href="#nodes/${esc(n.id)}/commands">记录</a>
        <button type="button" data-upgrade-node="${esc(n.id)}" ${issue||busy?'disabled':''}>${!n.online?'离线':busy?'暂不可用':'选择版本'}</button></div>
    </article>`;
  }
  update(panel,`<section class="mgHelp panel"><div><h2>OpenClaw 升级授权</h2>
    <p>官方已发布的版本需要逐台授权。在目标 Mac 打开「配置执行机.command」，选择「启用或调整管理授权」，填写允许升级到的固定版本。多个版本用英文逗号分隔。</p>
    <p>排空任务和待补传结果后重载 Worker。设备将重新上报 <code>WORKER_UPGRADES</code>。旧版未上报名单时，请先更新执行机程序。版本列表只表示本机许可，不代表软件包当前可下载。</p></div>
    <a href="https://github.com/openclaw/openclaw/releases" target="_blank" rel="noopener noreferrer">官方版本记录 ↗</a></section>
    <section class="mgVersions panel"><div class="mgHead"><h2>设备版本 · ${pool.nodes.length}</h2>
      <a href="#nodes">批量选择设备 ${icon('next')}</a></div>
      <p>调度端 ${esc(pool.controllerVersion)} · 显示最近一次上报的 CLI 版本。升级期间网关可能短暂中断。</p>
      ${pool.nodes.map(row).join('')||'<p>暂无已接入的设备。</p>'}</section>`);
  panel.onclick=e=>{
    const id=e.target.closest('[data-upgrade-node]')?.dataset.upgradeNode;
    const n=id&&findNode(id);
    if(!n||!panel.isConnected||!canOpen('management')||!$('#warning').hidden||!n.online||n.active||
      n.openCommand||!allowedUpgrades(n).length||activeToken!==sessionStorage.getItem(tokenKey))return;
    commandEditor([id],'upgrade');
  };
}
