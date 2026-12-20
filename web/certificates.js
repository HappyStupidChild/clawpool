'use strict';

const endpointNames={WORKER:'执行机',APP:'应用',MOBILE:'手机'};
const certLabels={ok:'有效期内',warning:'30 天内到期',critical:'7 天内到期',expired:'已过期',notYetValid:'尚未生效'};
function certificateNotice(add){
  const affected=(pool.tlsCertificates||[]).filter(c=>c.status!=='ok'||c.nameMatches===false);
  if(!affected.length)return;
  const mismatches=affected.filter(c=>c.nameMatches===false);
  const reasons=[];
  for(const status of ['expired','notYetValid','critical','warning']){
    const names=affected.filter(c=>c.status===status).map(c=>endpointNames[c.kind]);
    if(names.length)reasons.push(names.join('、')+'证书'+certLabels[status]);
  }
  if(mismatches.length)reasons.push(mismatches.map(c=>endpointNames[c.kind]).join('、')+'地址不匹配');
  add(affected.length+' 个 HTTPS 入口需要关注',reasons.join(' · '),
    action('endpoints','','检查证书'),affected.some(c=>c.nameMatches===false||c.status!=='warning'));
}

function endpointCertificate(c,url){
  if(!c)return url?'<p class="epNone">仅配置了发布地址，未检查外部证书。</p>':'';
  const left=c.validTo-pool.now;
  const time=left>=86400000?Math.floor(left/86400000)+' 天':
    left>=3600000?Math.floor(left/3600000)+' 小时':left>=60000?Math.floor(left/60000)+' 分钟':'不足 1 分钟';
  const stamp=c.status==='notYetValid'?date(c.validFrom)+' 生效':date(c.validTo)+' 到期';
  const scope=c.scope==='separate'?'发布地址与监听地址不同，请另行检查外部证书。':
    c.scope==='unpublished'?'未发布可供设备使用的地址。':
    c.nameMatches?'地址匹配':'证书与地址不匹配，请暂停使用。';
  const shared=c.sharedWith.length?'与'+c.sharedWith.map(k=>endpointNames[k]).join('、')+'共用证书':'';
  return `<div class="epCertLine"><span class="epBadge ${c.status}">${certLabels[c.status]}</span>
    <time>${esc(stamp)}</time></div>
    <p class="${c.nameMatches===false?'epMismatch':''}">${[
      left>0&&c.status!=='notYetValid'&&(time.startsWith('不足')?time:'剩余 '+time),shared,scope
    ].filter(Boolean).map(esc).join(' · ')}</p>`;
}

function showEndpoints(){
  if(!pool||!isAdmin())return;
  const row=(kind,id,title,purpose)=>{
    const mobile=kind==='MOBILE';
    return `<article class="guideCode epAddress" data-ep="${kind}">
      <div class="tools"><strong>${title}</strong>
        ${action('copyText',id,icon('copy')+'复制地址')}<span role="status" data-copy-status></span></div>
      <pre id="${id}"></pre><p class="epNone" data-ep-missing></p>
      <div data-ep-status></div>
      ${mobile?`<details id="epEnable" hidden><summary>如何启用手机访问</summary>
        <ol><li>在已初始化局域网的调度器打开「配置远程入口.command」，选择手机管理，确认保存。</li>
        <li>排空任务，在维护窗口重启「启动局域网控制台.command」。请勿把管理端口直接暴露到公网。</li>
        <li>为受管手机核验并配置信任，在「用户权限」发放个人令牌。电脑上重新打开本页，扫码进入。</li></ol>
        </details>`:''}
      ${mobile?`<details id="epScan" hidden>
        <summary>扫码打开手机控制台</summary>
        <div class="epScanBody"><div id="epCode"></div>
          <div><b>仅含管理地址</b><p>手机连接内网或 VPN，核对网址和证书后，用个人令牌登录。</p></div>
        </div></details>`:''}
      <p data-ep-help>${purpose}</p>
    </article>`;
  };
  info('接入地址',`<div id="endpointList">
    <p id="epSummary" role="status"></p>
    ${row('MOBILE','epMobile','手机与电脑 · 管理控制台','请在受信内网或 VPN 使用个人令牌登录。')}
    ${row('WORKER','epWorker','Mac 执行机 · Worker','登记时还需要每台 Mac 各自的接入码。')}
    ${row('APP','epApp','外部 Agent · 应用入口','远程 MCP 在地址后加 /mcp，使用独立应用令牌。')}
    <details class="epSteps"><summary>如何核对和更换证书</summary>
      <ol><li>显示的是控制端启动时载入的服务器证书，时间按本机时区显示。代理、完整证书链和终端信任需要另行核对。</li>
        <li>原生局域网部署可在调度器运行 <code>node ops/lan-status.mjs</code>，检查磁盘上的根证书和服务器证书。</li>
        <li>先排空任务，参照 <code>docs/lan.md</code> 轮换并重启。重新核对有效期、客户端信任及各入口连接。</li></ol>
    </details>
    <p class="notice">${pool.demo?'演示只在本机运行，不能用于登记真实设备。':
      '接入地址来自控制端配置，实际可达性取决于网络。原生局域网部署可运行「配置远程入口.command」，保存后在维护窗口重启调度器。'}</p>
    </div>`);
  $('#epScan').addEventListener('toggle',renderMobileCode);
  syncEndpoints();
}

function renderMobileCode(){
  const scan=$('#epScan'),box=$('#epCode');
  if(!scan||!box)return;
  box.replaceChildren();
  if(!scan.open||scan.hidden||!pool||!isAdmin()||!$('#warning').hidden)return;
  try{
    // Only the server-published mobile origin. Never encode location, a token or a deep link.
    const grid=mobileQrModules(pool.mobileUrl);
    const canvas=document.createElement('canvas'),scale=8;
    canvas.width=canvas.height=(grid.length+8)*scale;
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.fillStyle='#101e39';
    grid.forEach((row,y)=>row.forEach((on,x)=>{if(on)ctx.fillRect((x+4)*scale,(y+4)*scale,scale,scale);}));
    canvas.setAttribute('role','img');
    canvas.setAttribute('aria-label','手机管理地址二维码');
    box.append(canvas);
  }catch{box.textContent='无法生成二维码，请核对上方地址。';}
}

// Preserve focus, scroll position, copy feedback and expanded sections on each poll.
function syncEndpoints(){
  const list=$('#endpointList');
  if(!list||!editor.open||!pool||!isAdmin())return;
  const stale=!$('#warning').hidden, certs=pool.tlsCertificates||[];
  const summary=$('#epSummary');
  const text=stale?'已断开连接，地址为上次同步记录。恢复连接后再使用。':
    certs.length?'原生 HTTPS · '+certs.length+' 个入口已加载证书':'未启用原生 HTTPS 入口';
  if(summary.textContent!==text)summary.textContent=text;
  summary.classList.toggle('epOffline',stale);
  const missing={WORKER:'未设置 Worker 发布地址，请核对 WORKER_URL 或代理配置。',
    MOBILE:'未启用原生手机入口。如有管理代理，请向部署人员核对网址。',
    APP:'未设置应用发布地址，请核对 APP_URL 和应用入口。'};
  for(const row of list.querySelectorAll('[data-ep]')){
    const kind=row.dataset.ep,cert=certs.find(c=>c.kind===kind);
    const url=pool[kind.toLowerCase()+'Url']||'';
    const pre=row.querySelector('pre'),empty=row.querySelector('[data-ep-missing]');
    const local=url&&/^(?:localhost$|127\.|\[::1\]$|\[::(?:ffff:)?7f[0-9a-f]{2}:)/.test(new URL(url).hostname);
    const changed=pre.textContent!==url;
    if(changed){
      pre.textContent=url;
      row.querySelector('[data-copy-status]').textContent='';
    }
    pre.hidden=!url;
    empty.hidden=!!url&&!local;
    const note=local?'此地址仅限调度器本机。':missing[kind];
    if(!empty.hidden&&empty.textContent!==note)empty.textContent=note;
    const blocked=cert?.scope==='direct'&&(cert.nameMatches===false||['expired','notYetValid'].includes(cert.status));
    row.querySelector('button').hidden=!url||stale||blocked;
    const status=row.querySelector('[data-ep-status]');
    const body=stale?'':endpointCertificate(cert,url);
    if(status.innerHTML!==body)status.innerHTML=body;
    status.hidden=!body;
    const help=row.querySelector('[data-ep-help]');
    help.hidden=!url||stale||blocked;
    if(kind==='MOBILE'){
      $('#epEnable').hidden=!!(url||pool.demo||stale);
      const scan=$('#epScan');
      scan.hidden=!!(stale||!url||local||!cert?.nameMatches||cert.scope!=='direct'||
        !['ok','warning','critical'].includes(cert.status));
      if(changed||scan.hidden){
        scan.open=false;
        if($('#epCode').hasChildNodes())$('#epCode').replaceChildren();
      }
      if(!scan.hidden)help.hidden=true;
    }
  }
}
