'use strict';

const endpointNames={WORKER:'执行机',APP:'应用',MOBILE:'手机'};
const certLabels={ok:'有效期内',warning:'30 天内到期',critical:'7 天内到期',expired:'已过期',notYetValid:'尚未生效'};
function certificateNotice(add){
  const current=certificateAlert();
  if(current){
    const [level,label,detail]=current;
    add('Worker 证书 · '+label,detail,'<a href="#certificates">查看证书 '+icon('next')+'</a>',level==='error'||pool.certificateMonitor?.reason==='expiring');
  }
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
    ${!pool.demo?'<a href="#certificates" id="epMonitor">证书管理 · 查看自动续签和告警 '+icon('next')+'</a>':''}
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
  if($('#epMonitor'))$('#epMonitor').onclick=()=>editor.close();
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
    const body=stale?'':!cert&&kind==='WORKER'&&pool.certificateMonitor&&pool.certificateMonitor.reason!=='unconfigured'?
      '<p class="epNone">本机 Caddy · 9443 的检测结果见「证书管理」。其他代理地址请单独核对。</p>':endpointCertificate(cert,url);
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

// The dashboard uses only the scheduler Mac's timestamped, sanitized observation.
// A configured public URL can refer to a different proxy. Never infer its trust.
const certificateStale=r=>!$('#warning').hidden||!!r&&(r.stale||!r.checkedAt||pool.now-r.checkedAt>=180000);
function reportProblem(code){
  const messages={
    format:['报告格式不兼容','已收到体检文件。请同步调度 Mac 的体检程序和 Docker 控制端后刷新，暂时无法核对续签。'],
    clock:['体检时间异常','体检时间晚于控制端时间，请核对调度 Mac 和容器时钟。'],
    invalid:['体检文件异常','文件内容或结构不完整。请在调度 Mac 重新生成报告并检查挂载。'],
    permissions:['体检文件不可读','请检查报告是否为普通文件、容器能否读取，以及文件是否允许组或其他用户写入。'],
    absent:['未找到体检文件','请检查调度 Mac 的自动体检服务及 Docker 的只读挂载，首次启动请等待约一分钟。'],
    certificate:['证书信息不完整','已收到调度端体检，但未能采集或校验证书摘要。请检查 Worker 专用入口和体检程序。']
  };
  return Object.hasOwn(messages,code)?messages[code]:null;
}
function caddyControlIssue(r){
  if(r?.controlIssue==='unsupported')return '专用入口模板、容器挂载或运行配置不匹配。请核对调度端体检脚本和 Caddyfile 是否来自同一版本。';
  if(r?.controlIssue==='unavailable')return '体检服务无法读取本机 Caddy 管理状态。请检查 Docker Desktop 和专用入口容器。';
  if(r?.controlIssue==='unsafe')return '请核对专用入口的私网地址、活动网卡和入口配置文件权限。';
  return '请核对调度端自动体检服务与局域网 Worker 专用入口。';
}

function caddyVerdict(){
  const r=pool.certificateMonitor;
  if(!$('#warning').hidden)return ['unknown','同步中断','与调度端断开连接，恢复后将自动核对最新报告。'];
  if(!r)return ['unknown',...(reportProblem(pool.certificateReportIssue)||['暂无报告','在调度端启用每分钟自动体检，并核对体检服务与控制端是否已同步更新。'])];
  if(certificateStale(r))return ['warn','报告已过期','超过 3 分钟没有新报告。请检查调度端 Mac 的自动体检服务，以下为上次记录。'];
  if(r.mode==='paused'&&r.trusted&&r.state!=='warn')return ['warn','自动续签已暂停',
    r.pausedUntil>pool.now?'预计在 '+date(r.pausedUntil)+' 恢复。也可以现在开启自动续签。':'暂停期限已到，请核对 Caddy 是否恢复自动管理。'];
  if(r.mode==='renewing')return ['unknown','正在续签','正在核对是否已切换到新证书，请等待自动检测。'];
  if(r.mode!=='auto'&&r.reason==='healthy')return ['unknown','续签模式待核对','最近一次续签成功，当前证书验证通过。暂未确认自动续签设置。'+caddyControlIssue(r)];
  const labels={
    healthy:['自动续签正常','当前叶证书与 Caddy 的续签成功记录一致。Worker 沿用已信任的根证书，无需重新接入。'],
    pending:['等待续签记录','TLS 校验通过。尚未找到与当前叶证书匹配的续签日志，首次签发或日志轮转后可能出现此状态。'],
    noLogs:['无法读取续签记录','尚未确认最近一次自动续签。请核对调度 Mac 的 Docker Desktop 和 edge 容器日志。'],
    renewFailed:['续签失败','Caddy 报告签发或续签失败。请及时检查 edge 日志、磁盘空间和证书卷写入权限。'],
    expiring:['即将到期','叶证书将在 1 小时内到期。请立即检查 Caddy 续签日志并核对入口实际提供的证书。'],
    expired:['证书已过期','Worker 可能无法连接。请核对系统时间、证书链和 Caddy 续签日志，恢复后重新验证握手。'],
    untrusted:['证书校验失败','请核对入口地址、系统时间和原有根证书指纹，保留 TLS 校验。'],
    offline:['入口无法连接','请核对 edge 运行状态、调度端网卡和本地网络权限。当前证书状态未知。'],
    badConfig:['入口配置异常','请核对 ops/worker-lan.env 的私网地址、文件权限及调度端活动网卡。'],
    unconfigured:['未配置专用入口','自动续签监测适用于 Docker 的 Worker 局域网入口。使用外部代理时，请在对应代理核对证书。'],
    missingRoot:['无法读取根证书','请核对 ops/worker-lan-root.crt 的来源、文件权限和指纹。'],
    caExpiring:['签发机构证书临期','请核对根证书和中间证书的有效期。若需轮换根证书，请提前安排各执行机更新信任。']
  };
  return [r.state,...labels[r.reason]];
}

function certificateAlert(){
  const r=pool.certificateMonitor;
  if(!isAdmin()||pool.demo||r?.reason==='unconfigured')return null;
  if(!r)return r===null&&/^https:\/\/(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)[\d.]+:9443$/.test(pool.workerUrl)?
    ['warn',...(reportProblem(pool.certificateReportIssue)||['暂无报告','请核对调度端自动体检与 Worker 专用入口，暂时无法确认续签状态。'])]:null;
  const [state,label,note]=caddyVerdict();
  return state==='warn'||state==='error'||r.reason==='noLogs'?[state,label,note]:null;
}

function renderCertificateMonitor(){
  if(!pool||!isAdmin()||pool.demo)return;
  const r=pool.certificateMonitor;
  const [tone,label,note]=caddyVerdict();
  const stale=certificateStale(r);
  const events=r?.events||[],last=events.find(e=>e.kind==='renewed');
  const failures=events.filter(e=>e.kind==='failed').length;
  const onlyFailures=failures>0&&$('#cmErrors')?.getAttribute('aria-pressed')==='true';
  const latest=last?date(last.at):'暂无成功记录';
  const due=r?.expectedRenewAt;
  const windowText=stale?'等待最新报告':r?.mode==='paused'?'暂停中':r?.mode!=='auto'||!due?'暂无法估算':due<=pool.now?'已到预计续签时间':date(due);
  const expiry=r?.leaf?.until;
  const remaining=!expiry?'未获取到叶证书':stale?'以最新报告为准':
    expiry<=pool.now?'已过期':'剩余 '+elapsedLabel(expiry,pool.now);
  const observed=r?.checkedAt?date(r.checkedAt):'未收到报告';
  const identity=r?.trusted&&!stale?'已验证':'待核验';
  const chain=(field,title,detail)=>{
    const c=r?.[field];
    const state=!c?'未获取':stale?'上次记录':pool.now>=c.until?'已过期':pool.now<c.from?'尚未生效':
      field==='root'?r.trusted?'本机信任':'待核验':identity;
    return `<li><div><strong>${title}</strong><span>${state}</span></div>
      <p>${detail}</p>${c?`<time>${esc(date(c.from))} 生效</time><time>${esc(date(c.until))} 到期</time>`:''}</li>`;
  };
  const names={issued:'证书签发成功',renewed:'Caddy 续签成功',failed:'签发或续签失败'};
  const native=pool.tlsCertificates||[];
  const scroll=$('#cmHistory')?.scrollTop||0;
  const focused=document.activeElement?.closest('#cmPage [id]')?.id;
  const open=$('#cmHelp')?.open;
  update($('#content'),`<div id="cmPage">
    <div class="cmTop"><span>${icon('server')}局域网 Worker 入口 <b>Caddy · 9443</b></span>
      <a href="#nodes" id="cmNodes">节点管理 ${icon('next')}</a></div>
    <section class="panel cmHero" data-tone="${tone}" aria-label="自动续签状态">
      <div class="cmHeading"><span class="cmShield">${icon('certShield')}</span>
        <div><h2 id="cmStatus" role="status">${label}</h2><p>${note}</p>
        ${r&&pool.collectorVersion?`<p>采集端 ${esc(pool.collectorVersion)} · 调度端 ${esc(pool.controllerVersion)}，报告格式兼容。</p>`:''}</div></div>
      <div class="cmMetrics">
        <div><span>最近续签成功</span><strong>${esc(latest)}</strong><small>取自 Caddy 日志</small></div>
        <div><span>预计下次续签</span><strong>${esc(windowText)}</strong><small>按叶证书有效期的 2/3 估算</small></div>
        <div><span>当前叶证书到期</span><strong>${expiry?esc(date(expiry)):'尚未确认'}</strong><small>${esc(remaining)}</small></div>
      </div>
      <div class="cmStamp">${icon('clock')}<span>最近检测 ${esc(observed)} · 每分钟采集 · 本地时间</span></div>
    </section>
    ${certificateAccessSummary()}
    ${certificateControls(r)}
    <div class="cmColumns">
      <section class="panel cmBox"><div class="cmBar"><h2>证书链</h2><span>${stale?'等待更新':r?.trusted?'TLS 校验通过':'TLS 待核验'}</span></div>
        <ol class="cmChain">
          ${chain('leaf','服务端叶证书','Worker 连接时使用，由 Caddy 短期签发。')}
          ${chain('intermediate','中间证书','用于签发当前入口的叶证书。')}
          ${chain('root','根证书','Worker 核对证书链时使用的信任依据。')}
        </ol>
      </section>
      <section class="panel cmBox"><div class="cmBar"><h2>续签历史</h2><span>${events.length} 条记录</span>
        ${failures?`<button type="button" id="cmErrors" aria-controls="cmHistory" aria-pressed="${onlyFailures}">仅看失败（${failures}）</button>`:''}</div>
        <p>保留近 14 天内最多 32 条记录，日志轮转可能造成缺失。</p>
        <ol id="cmHistory" data-scroll-key="certificate-events" aria-label="签发与续签记录" ${events.length>5?'tabindex="0"':''}>
          ${events.map(e=>`<li class="cmEvent ${e.kind}">${icon(e.kind==='failed'?'x':'check')}<span>${names[e.kind]}</span><time>${esc(date(e.at))}</time></li>`).join('')}
        </ol>
        ${events.length?'':`<p class="cmEmpty">${r?.logsAvailable?'未找到匹配此入口的签发记录。':'暂无可读取的签发记录。'}</p>`}
      </section>
    </div>
    ${native.length?`<section class="panel cmBox"><div class="cmBar"><h2>原生 HTTPS 入口</h2></div>
      <p>控制端启动时载入的证书单独检查，代理证书由对应代理管理。</p>
      ${native.map(c=>`<div class="cmNative"><strong>${endpointNames[c.kind]}</strong>${endpointCertificate(c)}</div>`).join('')}</section>`:''}
    <details id="cmHelp" class="panel"><summary id="cmHelpToggle">如何核对自动续签和处理告警</summary>
      <p>Caddy 内部叶证书默认有效 12 小时，通常在剩余约 4 小时时自动续签。预计时间仅供参考，以新证书和成功日志为准。</p>
      <p>自动续签默认开启。暂停最多 1 小时，剩余不足 2 小时时禁止暂停。立即续签会尝试重新签发叶证书并恢复自动模式。若根证书失效、信任不匹配或入口离线，先修复对应问题再操作。</p>
      <p>在调度端 Docker Desktop 打开 clawpool-worker-lan → edge → Logs，核对 <code>certificate renewed successfully</code>。保留 certificates 数据卷，避免改变 Worker 信任的根证书。</p>
      <p>顶部刷新按钮读取最近报告。若超过 3 分钟未更新，请在调度端项目目录运行 <code>node ops/local-watch.mjs check</code> 检查登录自启和 Docker 服务。请在「操作日志 → 审计记录」搜索 <code>certificate-actions</code> 核对管理员操作。</p>
    </details>
  </div>`);
  bindCertificateControls();
  const errors=$('#cmErrors');
  if(errors){
    const filter=enabled=>{
      errors.setAttribute('aria-pressed',String(enabled));
      for(const item of $('#cmHistory').children)item.hidden=enabled&&!item.classList.contains('failed');
    };
    filter(onlyFailures);
    errors.onclick=()=>{
      filter(errors.getAttribute('aria-pressed')!=='true');
      $('#cmHistory').scrollTop=0;
    };
  }
  $('#cmHelp').open=!!open;
  $('#cmHistory').scrollTop=scroll;
  if(['cmNodes','cmHelpToggle','cmHistory','cmSwitch','cmRenew','cmErrors'].includes(focused))$('#'+focused)?.focus({preventScroll:true});
}

const cmActions={pause:'暂停自动续签',enable:'开启自动续签',renew:'立即续签'};
function certificateOptions(r){
  const last=pool.certificateAction;
  const locked=last&&['queued','running'].includes(last.status);
  const paused=r?.mode==='paused';
  const waiting=last&&(r?.checkedAt<=last.checkedAt||r?.checkedAt<(last.claimedAt??last.createdAt));
  const available=pool.certificateControlAvailable===true;
  const blocked=!r||certificateStale(r)?'需要连接调度端并取得最新报告。':
    locked?'请等待当前操作完成。':waiting?'等待下一份检测报告。':
    !['paused','auto'].includes(r.mode)?'尚未核实自动续签设置，暂不能手动操作。'+(r.reason==='healthy'?'':caddyControlIssue(r)):
    !available?'仅支持已核实的 Docker 专用入口，请核对体检服务和入口配置。':
    paused&&!r.pausedUntil?'没有有效的暂停期限，请等待下一份检测报告。':
    !r.root||r.root.until<=pool.now||r.root.from>pool.now?'请先核对根证书与系统时间。':'';
  const cannotSwitch=blocked||(!paused&&pool.certificateCooldowns?.pause>pool.now?'两次暂停需间隔 1 分钟，最早 '+date(pool.certificateCooldowns.pause)+' 再次申请。':!paused&&(!r?.trusted||r.leaf?.until-pool.now<7200000||r.root?.until-pool.now<7200000)?
    '证书未通过验证或剩余不足 2 小时，无法暂停。':'');
  const cannotRenew=blocked||(!r?.trusted&&r?.reason!=='expired'?'请先修复入口连接或证书信任。':
    pool.certificateCooldowns?.renew>pool.now?'两次手动续签需间隔 5 分钟，最早 '+date(pool.certificateCooldowns.renew)+' 再次申请。':'');
  return {paused,cannotSwitch,cannotRenew};
}

function certificateControls(r){
  const {paused,cannotSwitch,cannotRenew}=certificateOptions(r);
  const last=pool.certificateAction;
  const on=r?.mode==='auto';
  const previous=r&&certificateStale(r)?'上次记录 · ':'';
  const results={queued:'已提交，等待调度端领取',running:'正在执行，等待核验',
    succeeded:'已成功',expired:'请求超时，结果待核对',failed:'操作失败'};
  const failures={changed:'目标或配置已变化，请核对最新报告。',unavailable:'无法控制入口，请检查 Docker 和 Caddy 配置。',
    failed:'未能核实变更，请检查入口及日志。',timeout:'未收到执行结果，请核对最新报告。'};
  const blocked=[...new Set([cannotSwitch,cannotRenew].filter(Boolean))].join(' ');
  const detail=last?cmActions[last.action]+' · '+results[last.status]+' · '+date(last.finishedAt||last.createdAt)
    +(['queued','running'].includes(last.status)&&last.expiresAt?' · 请求截止 '+date(last.expiresAt):'')
    +(failures[last.result]?' · '+failures[last.result]:''):'';
  return `<section class="panel" id="cmControl" aria-label="续签控制">
    <div class="cmControls">
      <div class="cmMode">
        <button type="button" id="cmSwitch" role="switch" aria-checked="${on}" aria-label="自动续签" aria-describedby="cmGuide"
          ${cannotSwitch?'disabled':''}><span></span></button>
        <div><strong>${previous}自动续签 · ${paused?'已暂停':on?'已开启':r?.mode==='renewing'?'续签中':'待核实'}</strong>
          <p id="cmGuide">默认开启。暂停 1 小时后自动恢复，可随时提前开启。</p></div>
      </div>
      <button type="button" id="cmRenew" aria-describedby="cmRetry" ${cannotRenew?'disabled':''}>${icon('refresh')}立即续签</button>
    </div>
    <p id="cmRetry">自动续签失败时，点击「立即续签」重试并验证新证书。调度端每分钟检查一次操作请求。</p>
    ${blocked?`<p class="cmLimits">${esc(blocked)}</p>`:''}
    <p id="cmOutcome" role="status" data-state="${esc(last?.status)}">${esc(detail)}</p>
  </section>`;
}

function bindCertificateControls(){
  const dialog=$('#cmConfirm'),apply=$('#cmApply'),cancel=$('#cmCancel');
  const r=pool.certificateMonitor;
  const allowed=action=>{
    if(!pool||page!=='certificates'||!isAdmin()||pool.demo||!r||
      pool.certificateMonitor?.checkedAt!==r.checkedAt)return false;
    const opts=certificateOptions(pool.certificateMonitor);
    return action==='renew'?!opts.cannotRenew:!opts.cannotSwitch&&action===(opts.paused?'enable':'pause');
  };
  const decision={
    pause:'仅暂停本机 Worker 入口的自动续签 1 小时，期间继续使用现有证书。到时将自动恢复，重启入口也会恢复默认设置。',
    enable:'将本机 Worker 入口恢复到 Caddy 自动管理。若需要马上换发证书，请使用「立即续签」。',
    renew:'将为本机 Worker 入口请求新叶证书、恢复自动续签，并重新验证 9443 端口。保留原有根证书和执行机登记。'
  };
  function confirmAction(action){
    if(!allowed(action)||dialog.open)return;
    const owner=pool.user.id,token=activeToken;
    $('#cmTitle').textContent=cmActions[action]+'？';
    $('#cmDecision').textContent=decision[action];
    $('#cmError').textContent='';
    apply.textContent=action==='pause'?'暂停 1 小时':'确认'+cmActions[action];
    apply.disabled=cancel.disabled=false;
    const current=()=>dialog.open&&apply.onclick===send&&page==='certificates'&&pool?.user.id===owner&&
      token===activeToken&&token===sessionStorage.getItem(tokenKey)&&isAdmin()&&!pool.demo;
    cancel.onclick=()=>dialog.close();
    dialog.oncancel=e=>{if(cancel.disabled)e.preventDefault()};
    async function send(){
      if(!current()||apply.disabled)return;
      if(!allowed(action)){
        $('#cmError').textContent='报告或连接已变化，请关闭后重新确认。';
        apply.disabled=true;return;
      }
      apply.disabled=cancel.disabled=true;
      try{
        const result=await request('certificate-actions',{action,checkedAt:r.checkedAt});
        if(!current())return;
        pool.certificateAction=result;
        dialog.close();
        renderCertificateMonitor();
        toast('已提交，等待调度端执行并核验。');
        await refresh(false);
      }catch(err){
        if(!current())return;
        $('#cmError').textContent=err.status?err.message:'请求结果未知，请关闭并刷新核对，避免重复提交。';
        cancel.disabled=false;
        await refresh(false);
      }
    }
    apply.onclick=send;
    dialog.showModal();
  }
  $('#cmSwitch').onclick=()=>confirmAction(r?.mode==='paused'?'enable':'pause');
  $('#cmRenew').onclick=()=>confirmAction('renew');
}
