'use strict';

// Configuration reports stay in this administrator view, apart from general fleet
// state. The server and the specific machine both check permissions and revision.
function renderDeviceConfig(panel){
  if(!canOpen('management'))return;
  if(!panel.syncDeviceConfig)panel.syncDeviceConfig=deviceConfigView(panel);
  panel.syncDeviceConfig();
}

function deviceConfigView(panel){
  const token=activeToken,actor=pool.user.id,hash=location.hash;
  const current=()=>panel.isConnected&&location.hash===hash&&pool?.user?.id===actor&&canOpen('management')&&
    token===activeToken&&sessionStorage.getItem(tokenKey)===token;
  const live=()=>current()&&operationOnline();
  const focusId=hash.split('/')[2];
  let id=focusId||pool.nodes.find(n=>n.online)?.id||pool.nodes[0]?.id;
  const label=n=>agentWithId(n.name,n.id);
  let readNo=0,connection=0,disconnected=false;
  // A response or confirmation from before a disconnect cannot authorize a later edit.
  const identity=n=>JSON.stringify([connection,n?.id,n?.name,n?.machine?.fingerprint,n?.workerVersion,
    n?.online,n?.setupPending,n?.machine?.managed,pool.enrollmentRefs?.[n?.id]]);
  const observed=n=>JSON.stringify([n?.machine?.checkedAt,n?.machine?.gateway,n?.openCommand?.id,n?.openCommand?.status,
    n?.cap,n?.slotCeiling,n?.delivery?.blocked,n?.delivery?.fault,n?.paused,n?.agents]);
  const changed='设备、授权或配置已变化，请关闭后重新读取。';
  const sourceNames={inline:'本机配置',env:'环境变量',file:'文件引用',exec:'外部程序',store:'密钥存储',
    managed:'ClawPool 托管',none:'未显式配置',unknown:'来源未确认'};
  const actions={keep:'保留本机密钥',rotate:'设置新密钥',clear:'移除密钥配置'};
  const reasons={provider:'模型服务',runtime:'运行参数',mac:'临时防休眠'};
  const onOff=v=>v===true?'开启':v===false?'关闭':'未上报';
  const value=(v,unit='')=>v!==null&&v!==undefined&&v!==''?String(v)+unit:'未设置';
  const endpointFor=p=>p.redacted?'地址已隐藏':p.baseUrl||'未设置';
  const keyFor=p=>sourceNames[p.keySource]||'来源未确认';
  const nameFor=p=>p.id;
  const listOf=(items,fmt)=>items?.length?items.map(fmt).join(''):'<p>暂未上报</p>';
  const optionsFor=(values,hint='保留现有设置')=>option('',hint)+selectItems(values);
  const cells=items=>`<dl class="dcCells">${Object.entries(items).map(([k,v])=>`<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`;
  const models=c=>Array.isArray(c.models)?c.models:[];
  const grant=(c,key)=>c.permissions?.providers?.find(p=>p.id===key);
  const provider=(c,key)=>{
    const existing=c.claw?.providers?.find(p=>p.id===key);
    if(existing)return existing;
    if(c.claw&&/^clawpool-[a-z0-9][a-z0-9-]{0,39}$/.test(key)&&grant(c,key))return {
      id:key,models:[],create:true,baseUrl:'',api:'',keySource:'none',editable:true
    };
  };
  const secure=()=>window.isSecureContext&&crypto.subtle;
  const issue=(n,c,type,key)=>{
    if(!n?.online)return '离线，仅展示上次报告';
    if(n.setupPending)return '请先确认设备的接入配置';
    if(n.mock||!n.machine)return '尚未收到真实设备清单';
    if(commandBusy(n,'config.apply'))return '设备有运维操作待处理';
    if(n.machine.power?.pendingPower)return '已有电源计划';
    if(n.delivery?.blocked||n.delivery?.fault)return n.delivery.fault?'回传队列异常，请检查执行机存储':'正在补传原结果，请稍后重试';
    if(!c||c.protocol!==1)return '未收到配置报告，请检查 Worker 版本';
    if(type!=='mac'&&!c.writable)return c.reason||'本机未授权配置写入';
    if(type==='runtime'&&(!c.permissions?.runtime||!c.claw?.defaults))return '本机未授权调整运行参数';
    if(type==='mac'&&(!c.permissions?.mac||!c.mac?.canKeepAwake))return '本机未授权或不支持临时防休眠';
    if(type==='provider'){
      const p=provider(c,key),g=grant(c,key);
      if(!p)return '未发现相同的模型服务';
      if(!p.editable)return '存在独立认证、自定义请求或不兼容的配置，仅可查看';
      if(!g?.urls?.length)return '本机尚未授权此服务的请求地址';
      if(p.create&&!models(c).some(m=>m.startsWith(key+'/')))return '请先在本机授权至少一个该服务的模型。';
      if(p.profile&&!g.urls.includes(p.baseUrl))return '存在独立认证档案，请在本机授权当前地址。';
      if(!g.urls.includes(p.baseUrl)&&(!g.keys||p.auth==='none'||!secure()||!c.publicKey))
        return '当前地址未获授权。请核对本机允许的地址和密钥权限。';
    }
    return '';
  };
  let diagnosis;
  const read=async (nodes,inspect=false)=>{
    const r=await request('device-config/read',{nodes});
    if(!Array.isArray(r?.items)||r.items.length!==nodes.length||
      new Set(r.items.map(i=>i.node)).size!==nodes.length||r.items.some(i=>!nodes.includes(i.node)))
      throw Error('设备报告不完整，请重新读取。');
    if(inspect)return r.items[0];
    return new Map(r.items.map(i=>[i.node,i.configuration]));
  };
  let config,loading=false,error='',next=0,seen,category=hash.split('/')[3]==='verify'?'verify':'provider',lastChecked;
  const get=key=>panel.querySelector('#dc'+key);
  panel.innerHTML=`<div id="dcView">
    <div class="panel dcTop"><div class="dcHeading">
      <label>当前设备<select id="dcNode"></select></label><div id="dcSummary"></div>
      <div class="dcActions"><button type="button" id="dcReload">${icon('refresh')}读取报告</button>
      <button type="button" data-dc-command="probe" id="dcProbe">重新探测</button></div>
    </div><div id="dcNote" role="status"></div></div>
    <div class="dcSwitch" role="navigation" aria-label="设备配置分类">${[['provider','plug','模型服务'],['runtime','controls','OpenClaw'],['mac','server','Mac 设置'],['verify','controls','生效核验']].map(([tab,i,t])=>
      `<button type="button" data-dc-tab="${tab}">${icon(i)}${t}</button>`).join('')}</div>
    <div id="dcBody"></div><div class="dcFooter" id="dcTools"></div>
  </div>`;
  const view=get('View');
  const control=(n,type,key='')=>{
    const why=issue(n,config,type,key);
    if(why)return `<p class="dcReason">${esc(why)}</p>`;
    const one=type==='provider'?(provider(config,key)?.create?'创建服务':'编辑服务'):type==='runtime'?'调整参数':'设置防休眠';
    const button=(mode,text)=>`<button type="button" data-dc-edit="${type}" data-dc-id="${esc(key)}" data-dc-mode="${mode}"
      class="${mode==='one'?'primary':''}" ${loading||error||!live()?'disabled':''}>${text}</button>`;
    return `<div class="dcActions">${button('one',one)}${pool.nodes.length>1?button('many','批量设置'):''}</div>`;
  };
  function providersView(n,c){
    const {providers=[],mode,truncated}=c;
    const available=config.permissions?.providers?.filter(g=>provider(config,g.id)?.create)??[];
    return `<div class="dcLine"><h2>模型服务商 · ${providers.length}</h2><p>${mode?'配置模式 '+esc(mode)+' · ':''}仅显示显式配置，密钥只显示来源。</p></div>
      ${truncated?'<p class="notice">配置超出上报范围，部分内容未显示。请在本机核对完整配置。</p>':''}
      ${providers.length?'':empty('没有检测到自定义模型服务商。内置模型及登录认证请在「OpenClaw」核对。')}
      ${available.map(g=>`<section class="panel dcSection dcCreate">
        <div class="dcLine"><h3>${icon('add')}新增服务 · ${esc(g.id)}</h3>${control(n,'provider',g.id)}</div>
        <p>来自本机的新增许可。选择已授权地址、协议和模型并设置新密钥后创建。</p>
      </section>`).join('')}
      ${providers.map(p=>`<section class="panel dcSection" data-dc-provider="${esc(p.id)}">
        <div class="dcLine"><h3>${icon('plug')}${esc(p.id)}</h3>${control(n,'provider',p.id)}</div>
        <div class="dcEndpoint">${cells({'请求地址':endpointFor(p),'API 协议':value(p.api),'密钥来源':keyFor(p)})}</div>
        ${cells({'认证方式':value(p.auth),'服务超时':value(p.timeoutSeconds,' 秒'),'输出上限':value(p.maxTokens),
          '独立配置':[p.profile&&'认证档案',p.headers&&'自定义请求头',p.requestOverride&&'请求覆盖'].filter(Boolean).join('、')||'未发现'})}
        ${p.profile?'<p class="dcReason">本机有独立认证档案，调用时可能优先使用。修改密钥只影响服务商配置，不能更改该档案或切换请求地址。</p>':''}
        <details class="dcModels" ${providers.length===1?'open':''}><summary>服务模型 · ${p.models.length}</summary>
          ${listOf(p.models,m=>`<div class="dcModel"><b>${esc(m.id)}</b>
            <p>${esc(m.api||p.api||'默认协议')} · ${esc(m.input?.join(' / ')||'默认输入')} · 推理 ${onOff(m.reasoning)}</p>
            <p>上下文窗口 ${value(m.contextWindow)} · 上下文上限 ${value(m.contextTokens)} · 输出上限 ${value(m.maxTokens)}</p>
            ${m.redacted||m.baseUrl||m.headers?`<p>${m.redacted||m.baseUrl?esc(endpointFor(m)):''} ${m.headers?'含独立请求头':''}</p>`:''}</div>`)}
        </details>
      </section>`).join('')}`;
  }
  function runtimeView(n,c){
    const d=c.defaults,g=c.gateway;
    return `<section class="panel dcSection">
      <div class="dcLine"><h2>默认模型与运行参数</h2>${control(n,'runtime')}</div>
      ${cells({'默认对话模型':d.model||n.machine.model||'未上报','备用模型顺序':d.fallbacks?.join(' → ')||'未配置',
        '图像模型':value(d.imageModel),'图像备用顺序':d.imageFallbacks?.join(' → ')||'未配置','最大并发':value(d.maxConcurrent),
        '子智能体并发':value(d.subagentConcurrency),'执行超时':value(d.timeoutSeconds,' 秒'),'上下文上限':value(d.contextTokens),'沙箱':value(d.sandbox)})}
      <h3>智能体模型</h3>
      <div class="dcAgents">${listOf(n.machine?.agents,a=>`<a href="#nodes/${esc(n.id)}/agents/${esc(a.id)}"><b>${esc(agentWithId(a.name,a.id))}</b><span>${esc(a.model||'未识别')}</span>${icon('next')}</a>`)}</div>
      <div class="dcActions"><button type="button" data-dc-command="model.set">设置智能体模型</button>
        <a href="#nodes/${esc(n.id)}/agents">智能体与技能 ${icon('next')}</a></div>
      </section><section class="panel dcSection"><h2>网关与权限</h2>
      ${cells({'网关模式':value(g.mode),'监听范围':value(g.bind),'端口':value(g.port),'网关认证':value(g.auth),'TLS':onOff(g.tls),'工具配置':value(c.tools?.profile)})}
      ${[['渠道',c.channels],['插件',c.plugins]].map(([title,items])=>`<h3>${title} · ${items.length}</h3><div class="dcBadges">
        ${listOf(items,x=>`<span>${esc(x.id)} · ${onOff(x.enabled)}</span>`)}</div>`).join('')}
      <p>监听和认证设置、渠道与插件只供核对。涉及访问权限的调整请在目标 Mac 完成。</p></section>`;
  }
  function macView(n,m){
    const timer=v=>v===0?'永不':value(v,' 分钟');
    const power=n.machine?.power;
    return `<section class="panel dcSection"><div class="dcLine"><h2>电源与休眠</h2>${control(n,'mac')}</div>
      ${cells({'电源':({ac:'交流电',battery:'电池',ups:'UPS'})[m.powerSource]||'未上报',
        '临时防休眠':m.awakeUntil>pool.now?'截至 '+date(m.awakeUntil):'未生效','网络唤醒':onOff(m.wakeOnLan),
        '系统休眠':timer(m.sleepMinutes),'显示器休眠':timer(m.displaySleepMinutes),'硬盘休眠':timer(m.diskSleepMinutes),
        '电能小憩':onOff(m.powerNap),'来电自启':onOff(power?.autoRestart)})}
      <p>休眠时间为交流供电设置。临时防休眠在 Worker 退出时结束，不会解除屏幕锁定。</p>
      <div class="dcActions"><a href="#nodes/${esc(n.id)}/power">开关机、定时和来电自启 ${icon('next')}</a></div>
    </section><section class="panel dcSection"><h2>系统与安全</h2>
      ${cells({'macOS':value(m.macOS),'架构':value(m.arch),'运行时长':value(m.uptimeMinutes,' 分钟'),'活动网口':value(m.networkInterfaces),
        '磁盘总量':formatDisk(m.diskTotalGB),'磁盘可用':formatDisk(m.diskFreeGB),'系统防火墙':onOff(m.firewall),
        '自动检查更新':onOff(m.automaticChecks),'FileVault':({on:'已启用',off:'已关闭'})[power?.fileVault]||'未上报'})}
    </section>`;
  }
  const verifyLabels={slots:'Worker 并发',agents:'智能体名单',stable:'稳定版托管',fixed:'固定版本清单',
    workerStartup:'Worker 登录自启',gatewayStartup:'Gateway 登录自启','gateway.mode':'网关模式','gateway.port':'网关端口',
    'gateway.bind':'监听范围','gateway.auth':'网关认证','gateway.tls':'网关 TLS',tools:'工具配置',sandbox:'沙箱模式',
    providers:'模型服务',plugins:'插件',channels:'渠道'};
  const verifyState={matched:'核验一致',unverified:'运行待核验',pending:'运行有差异',drift:'保存值有差异',unknown:'无完整报告',
    blocked:'需处理',stale:'报告已过期',observed:'仅有运行值',except:'已设例外',queued:'等待下发',running:'已下发，待回执',
    received:'设备已收到',review:'结果待核查',failed:'执行失败',cancelled:'已取消',rejected:'已拒绝'};
  const keyName=k=>verifyLabels[k]||runtimeFields[k]||k;
  const format=(v,missing='—')=>v==null||v===''?missing:Array.isArray(v)?v.join('、')||'空清单':typeof v==='boolean'?onOff(v):String(v);
  const problems=['pending','drift','blocked','failed','review','cancelled','rejected'];
  function verification(n){
    const d=diagnosis;
    if(!d)return empty('暂无核验数据，请读取设备报告。');
    const stale=!n.online||!d.fresh||!live()||!!error;
    const rows=d.rows;
    const trouble=rows.filter(x=>problems.includes(x.status));
    const tips={worker:'设备保存值 → Worker 当前使用值',saved:'仅读取已保存设置',cli:'运行值来自 CLI 模型状态',follow:'自动跟随已发现的智能体',
      probe:'托管文件 → 最近一次探测',startup:'登录服务设置 → 进程健康状态'};
    function render(r){
      const blocked=stale||!d.complete||loading||commandBusy(n,'config.apply');
      const action=(mode,title)=>`<button type="button" class="simple" data-field="${esc(r.key)}" data-verify-action="${mode}" ${blocked?'disabled':''}>${title}</button>`;
      const buttons=(r.canAccept?action('accept',r.target==null?'设为目标':'接受当前值'):'')+
        (r.canExcept?action('except','设为例外'):'')+(r.restore!==undefined?action('restore','恢复目标'):'')+
        (r.rollback!==undefined?action('rollback','恢复修改前的值'):'');
      const tier=stale?'stale':problems.includes(r.status)?'attention':r.status;
      const saved=r.source==='follow'?'自动跟随':format(r.saved);
      const state=stale?'等待新报告':r.status==='matched'&&r.key==='model'?'CLI 已读到':verifyState[r.status]||'待核对';
      return `<article class="dcCheck" data-verify-row="${esc(r.key)}">
        <div><strong>${esc(keyName(r.key))}</strong><small>${esc(tips[r.source])}</small></div>
        <div><small>目标配置</small>${esc(format(r.target,'未指定'))}</div>
        <div><small>设备已保存</small>${esc(saved)}</div>
        <div><small>实际运行</small>${esc(format(r.running,'未确认'))}</div>
        <div><span class="dcFlag" data-level="${tier}">${esc(state)}</span>
          ${r.receipt?`<small>变更回执 · ${esc(r.receipt==='done'?'已完成':verifyState[r.receipt]||'待确认')}</small>`:''}</div>
        ${buttons?`<div class="dcChoices">${buttons}</div>`:''}
      </article>`;
    }
    const events=[...d.history.map(e=>[e.seenAt,e.field,'检测到保存值变化']),
      ...d.changes.map(e=>[e.createdAt,e.field,({submit:'提交修改',accept:'接受保存值',except:'标记例外'})[e.action]+' · '+e.actor])]
      .sort((a,b)=>b[0]-a[0]).slice(0,20);
    const waiting=rows.filter(x=>['queued','running','received'].includes(x.status)).length;
    const guide=stale?'设备离线或报告过期，以下为上次观测。':n.setupPending?'接入尚未完成，请先确认接单设置。':
      n.reportedAgents?.length&&!n.agents?.length?'当前策略下没有接单智能体。请核对接单范围和暂停状态。':!d.gateway?'Gateway 健康检查未通过，请核对自启和运行状态。':
      d.blocked?'结果补传异常，请先核对执行机存储和补传状态。':!d.workerEvidence?'未收到运行明细。请确认已登记的 Worker 为 rc.73 或更新版本。':
      trouble.length?'请逐项核对差异，修改前先查看设备回执。':waiting?'变更尚在执行，请等待回执和新报告，不要重复下发。':
      !d.complete?'配置报告缺失、过期或不完整，请重新探测。':'本次未发现已确认的差异。';
    return `<section class="panel dcSection">
      <div class="dcLine"><h2>配置生效核验</h2><span>${stale?'待刷新':trouble.length+' 项需处理'+(waiting?' · '+waiting+' 项应用中':'')}</span></div>
      <p>${esc(guide)}${!stale&&!n.setupPending&&n.reportedAgents?.length&&!n.agents?.length?` <a href="#nodes/${esc(n.id)}/agents">查看智能体与技能</a>`:''}</p>
      ${cells({'当前调度并发':value(d.effectiveSlots),'本机授权上限':value(d.ceiling),'结果待补传':value(d.delivery,' 项'),'接单状态':stale?'待核对':d.paused?'已暂停':d.ready?'已就绪':'未就绪'})}
      <p>并发目标可覆盖本机默认值，资源池和负载策略仍会限制实际派单。模型状态来自 CLI，实际调用需另行试单。文件回读完成后，网关可能仍需重载。</p>
      ${[...trouble,...rows.filter(x=>!trouble.includes(x))].map(render).join('')}
      <details data-log><summary>最近变更 · ${events.length} 条</summary>
        ${events.map(([at,k,t])=>`<p>${date(at)} · ${esc(keyName(k))} · ${esc(t)}</p>`).join('')||'<p>暂无变更记录。</p>'}
      </details></section>`;
  }
  function reconcileField(field,action){
    const row=diagnosis?.rows.find(x=>x.key===field),item={id,c:config,identity:seen};
    if(!row||!live()||!diagnosis.complete||!config||loading||error)return;
    const revision=diagnosis.revision;
    if(action==='restore'||action==='rollback'){
      if(row[action]===undefined)return;
      try{validate([item],'runtime');review({type:'runtime',[field]:row[action]},[{...item,diagnosisRevision:revision}]);}
      catch{toast(changed);}
      return;
    }
    const accept=action==='accept';
    const title=accept?'接受当前保存值':'标记配置例外';
    edit(title,`<div class="dcDialog">${cells({'设备':label(findNode(id)),'字段':keyName(field),'当前目标':format(row.target,'未指定'),'设备已保存':format(row.saved,'未设置')})}
      <p>${accept?'以当前设备保存值作为核对目标。':'保留原目标并单独标注此设备的差异。'}仅更新核对记录，不会写入设备或改变授权。</p></div>`,title,async()=>{
      if(!live()||seen!==item.identity||diagnosis?.revision!==revision)throw Error(changed);
      await request('device-config/reconcile',{node:id,field,action,revision});
      next=0;
      await load();
      return '核对记录已更新。';
    });
  }
  function paint(){
    if(!current())return;
    const n=findNode(id),off=!live();
    const nodes=get('Node');
    update(nodes,(!n?option('',pool.nodes.length?'请重新选择设备':'暂无设备'):'')+
      pool.nodes.map(x=>option(x.id,label(x)+(x.online?'':' · 离线'))).join(''));
    nodes.value=n?id:'';
    get('Reload').disabled=!n||loading||off;
    const when=config?.checkedAt?date(config.checkedAt):'尚未收到报告';
    update(get('Summary'),n?`<a href="#nodes/${esc(id)}">${n.online?'在线':'离线'} · Worker ${esc(n.workerVersion||'未上报')} ${icon('next')}</a><p>${when}</p>`:'');
    update(get('Note'),off?'<p class="notice">连接中断。恢复后自动重新读取报告，请先暂停修改。</p>':error?`<p class="notice">${esc(error)}</p>`:loading?'<p>正在读取设备报告…</p>':!n?'':`<p>${!n.online?'当前为上次报告。':''}
      ${config?.writable?'按本机授权调整设置。':esc(config?.reason||'仅可查看本机已上报的配置。')}
      ${n.setupPending?`<a href="#nodes/${esc(id)}/enrollment">确认接单智能体和并发</a>`:
      !n.online?'<a href="#connections">查看接入诊断</a>':commandBusy(n,'config.apply')?`<a href="#nodes/${esc(id)}/commands">查看未结束的运维操作</a>`:'「读取报告」查看已上报的配置，「重新探测」请求设备更新报告。'} <button type="button" class="simple" id="dcGuide">授权说明</button></p>`);
    for(const btn of view.querySelectorAll('[data-dc-tab]'))btn.setAttribute('aria-pressed',String(btn.dataset.dcTab===category));
    const report=category==='mac'?config?.mac:config?.claw;
    let content;
    if(!n)content=empty(pool.nodes.length?'找不到该设备，请重新选择。':'请先接入执行机并等待心跳。');
    else if(category==='verify')content=verification(n);
    else if(!config)content=loading?'':empty('尚未收到详细配置。请核对 Worker 版本，旧版需先<a href="#management/versions">更新 Worker</a>。');
    else if(!report)content=empty('本次未取得'+(category==='mac'?' macOS ':' OpenClaw ')+'配置，请检查本机授权后重新探测。');
    else content=category==='provider'?providersView(n,report):category==='runtime'?runtimeView(n,report):macView(n,report);
    const body=get('Body');
    const expanded=body.querySelector('[data-log][open]');
    const modelsOpen=new Map([...body.querySelectorAll('.dcModels')].map(el=>[el.closest('[data-dc-provider]').dataset.dcProvider,el.open]));
    update(body,content);
    if(expanded)body.querySelector('[data-log]')?.setAttribute('open','');
    for(const el of body.querySelectorAll('.dcModels')){
      const key=el.closest('[data-dc-provider]').dataset.dcProvider;
      if(modelsOpen.has(key))el.open=modelsOpen.get(key);
    }
    update(get('Tools'),n?`<div class="dcActions"><button type="button" data-dc-command="backup">备份主配置</button>
      <button type="button" data-dc-command="gateway.restart">重启网关</button>
      <a href="#nodes/${esc(id)}/backups">配置备份</a><a href="#nodes/${esc(id)}/commands">运维记录</a>
      <a href="#operationBatches/${esc(id)}">运维批次</a></div>`:'');
    for(const btn of view.querySelectorAll('[data-dc-command]')){
      const kind=btn.dataset.dcCommand;
      btn.disabled=off||!n?.online||!n.machine||commandBusy(n,kind)||kind!=='probe'&&!n.machine.managed;
    }
  }
  async function load(){
    if(loading||!live()||!findNode(id))return;
    const start=identity(findNode(id)),at=observed(findNode(id)),seq=++readNo;
    loading=true;error='';
    get('Reload').disabled=true;
    if(!config)paint();
    try{
      const data=await read([id],true);
      if(!live()||seq!==readNo||identity(findNode(id))!==start)return;
      if(observed(findNode(id))!==at){
        lastChecked=null;
        error='设备状态已变化，正在核对新报告。';
        return;
      }
      config=data.configuration;diagnosis=data.diagnostics;
      lastChecked=at;
    }catch{
      if(seq===readNo)error='无法读取配置，已禁止变更。请核对连接和权限后重试。';
    }finally{
      if(seq===readNo){
        loading=false;next=Date.now()+(lastChecked===null?0:category==='verify'?5000:30000);paint();
      }
    }
  }

  // A batch is limited to 50 devices. Keep the source first and resolve each
  // selected node's own grants, revision and public key before review.
  function scope(type,key){
    const selected=new Map([[id,{id,c:config,identity:seen}]]),cache=new Map(selected);
    edit('批量设置 · '+(key||reasons[type]),`<div class="dcDialog" id="dcScope">
      <label>筛选目标设备<input type="search" id="dcQuery" placeholder="搜索设备名称或节点 ID"></label>
      <p>当前设备 ${esc(label(findNode(id)))} 始终包含在内。只会下发明确修改的字段。</p>
      <div class="dcActions"><button type="button" id="dcSelect">勾选本页可用设备</button>
        <button type="button" id="dcClear" class="simple">清除其他选择</button></div>
      <div id="dcChoices"></div>
      <div class="dcLine"><small id="dcCount" role="status"></small><div class="dcActions">
        <button type="button" id="dcPrev">上一页</button><button type="button" id="dcNext">下一页</button></div></div>
    </div>`,'下一步',()=>{
      if(busy||selected.size<2)throw Error('请勾选至少一台其他设备。');
      start(type,key,[...selected.values()]);
      return false;
    });
    const box=$('#dcScope'),query=$('#dcQuery'),list=$('#dcChoices');
    let page=0,seq=0,busy=false;
    function count(){
      $('#dcCount').textContent='第 '+(page+1)+' 页 · 共选 '+selected.size+' / 50 台';
    }
    async function refreshPage(){
      const serial=++seq,needle=query.value.trim().toLowerCase();
      const all=pool.nodes.filter(n=>n.id!==id&&label(n).toLowerCase().includes(needle));
      const nodes=all.slice(page*49,page*49+49);
      const fresh=nodes.filter(n=>!cache.has(n.id)).map(n=>({id:n.id,identity:identity(n)}));
      $('#dcPrev').disabled=!page;
      $('#dcNext').disabled=page*49+49>=all.length;
      $('#dcSelect').disabled=busy=true;
      count();
      list.innerHTML='<p>正在核对设备权限…</p>';
      try{
        if(fresh.length){
          const rows=await read(fresh.map(n=>n.id));
          if(!box.isConnected||!current()||serial!==seq)return;
          for(const item of fresh)cache.set(item.id,{...item,c:rows.get(item.id)});
        }
        list.innerHTML=nodes.map(n=>{
          const item=cache.get(n.id),why=item.identity!==identity(findNode(n.id))?changed:issue(findNode(n.id),item.c,type,key);
          const checked=selected.has(n.id);
          return `<label class="dcChoice"><input type="checkbox" value="${esc(n.id)}" ${checked?'checked':''} ${why&&!checked?'disabled':''}>
            <span>${esc(label(n))}<small>${esc(why||(key?endpointFor(provider(item.c,key)):'可共同设置'))}</small></span></label>`;
        }).join('')||'<p>没有其他匹配设备。</p>';
        $('#dcSelect').disabled=!list.querySelector('input:enabled');
      }catch{if(serial===seq)list.innerHTML='<p class="error">未能读取当前页，请重新筛选。</p>';}
      finally{if(serial===seq)busy=false;}
    }
    list.onchange=e=>{
      const input=e.target;
      if(input.checked&&selected.size>=50){input.checked=false;$('#editError').textContent='每批最多 50 台。';return;}
      if(input.checked)selected.set(input.value,cache.get(input.value));else selected.delete(input.value);
      count();
    };
    $('#dcPrev').onclick=()=>{page--;refreshPage();};
    $('#dcNext').onclick=()=>{page++;refreshPage();};
    $('#dcClear').onclick=()=>{for(const k of selected.keys())if(k!==id)selected.delete(k);refreshPage();};
    $('#dcSelect').onclick=()=>{
      for(const input of list.querySelectorAll('input:enabled:not(:checked)')){
        if(selected.size===50)break;
        selected.set(input.value,cache.get(input.value));input.checked=true;
      }
      count();
    };
    query.oninput=()=>{page=0;refreshPage();};
    refreshPage();
  }
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const intersect=(items,fn)=>[...new Set(fn(items[0]))].filter(v=>items.every(x=>fn(x).includes(v)));
  const runtimeFields={model:'默认对话模型',imageModel:'图像模型',fallbacks:'备用模型顺序',maxConcurrent:'最大并发',subagentConcurrency:'子智能体并发',timeoutSeconds:'超时（秒）'};
  const limitFields={contextWindow:'上下文窗口',contextTokens:'上下文上限',maxTokens:'最大输出',reasoning:'推理'};
  const numeric=(key,caption,max,items,fn)=>{
    const values=items.map(fn);
    const hint=values.every(x=>x===values[0])?value(values[0]):'各机不同';
    return `<label>${caption}<input type="number" name="${key}" placeholder="${esc('当前 '+hint)}" step="1" min="1" max="${max}" inputmode="numeric"></label>`;
  };
  const numberChanges=(form,keys)=>Object.fromEntries(keys.filter(k=>form.get(k)).map(k=>[k,Number(form.get(k))]));
  function runtimeEditor(items){
    const allowed=intersect(items,x=>models(x.c));
    const route=k=>{
      const current=items.map(x=>x.c.claw.defaults[k]);
      const hint=current.every(v=>v===current[0])?(current[0]||'未配置'):'各机不同';
      return '<select name="'+k+'" '+(allowed.length?'':'disabled')+'>'+
        optionsFor(allowed,(allowed.length?'沿用 · ':'无共同授权 · ')+hint)+'</select>';
    };
    const numbers=['maxConcurrent','subagentConcurrency','timeoutSeconds'].map(k=>numeric(k,runtimeFields[k],k==='timeoutSeconds'?86400:64,
      items,x=>x.c.claw.defaults[k])).join('');
    return {
      fields:`<div class="dcGrid">${numbers}</div>
        <label>默认对话模型${route('model')}</label>
        <label>图像模型${route('imageModel')}</label>
        <label>备用模型顺序<select name="fallbackMode">
          <option value="">保留现有设置</option>${allowed.length?option('set','按选择顺序替换'):''}${option('clear','清空备用模型')}</select></label>
        <div id="dcFallbacks" hidden><div id="dcList"></div><button id="dcAdd" type="button">${icon('add')}添加备用模型</button></div>
        <p>${allowed.length?'仅列出所选设备共同授权的模型。':'没有共同授权的模型。可减少所选设备，或在执行机核对 WORKER_MODELS 后刷新。并发与超时仍可单独设置。'}</p>`,
      mount(){
        const list=$('#dcList'),add=$('#dcAdd'),mode=editForm.elements.fallbackMode;
        const draw=()=>{
          const el=document.createElement('label');
          el.className='dcFallback';
          el.innerHTML=`<select name="backupModel" aria-label="备用模型">${optionsFor(allowed,'请选择备用模型')}</select><button type="button">移除</button>`;
          el.querySelector('button').onclick=e=>{e.preventDefault();el.remove();add.disabled=false;};
          list.appendChild(el);add.disabled=list.children.length>=10;
        };
        add.onclick=draw;
        mode.onchange=()=>{$('#dcFallbacks').hidden=mode.value!=='set';if(mode.value==='set'&&!list.children.length)draw();};
      },
      change(d){
        const values=numberChanges(d,['maxConcurrent','subagentConcurrency','timeoutSeconds']);
        for(const k of ['model','imageModel'])if(d.get(k))values[k]=d.get(k);
        if(d.get('fallbackMode')==='clear')values.fallbacks=[];
        if(d.get('fallbackMode')==='set'){
          const ids=d.getAll('backupModel');
          if(!ids.length||ids.some(s=>!allowed.includes(s))||new Set(ids).size!==ids.length)
            throw Error('请按顺序选择不同的备用模型。');
          values.fallbacks=ids;
        }
        if(items.some(({c})=>(values.fallbacks||c.claw.defaults.fallbacks).includes(values.model||c.claw.defaults.model)))
          throw Error('主模型不能同时作为备用模型，请核对所有目标的配置。');
        for(const k in values)if(items.every(x=>same(x.c.claw.defaults[k],values[k])))delete values[k];
        if(!Object.keys(values).length)throw Error('请先调整至少一个参数。');
        return {type:'runtime',...values};
      }
    };
  }
  function providerEditor(items,key){
    const sources=items.map(x=>provider(x.c,key));
    const creating=sources.some(p=>p.create),hasProfile=sources.some(p=>p.profile);
    const urls=intersect(items,x=>grant(x.c,key).urls).filter(url=>sources.every(p=>!p.profile||p.baseUrl===url));
    const sharedModels=intersect(items,x=>[...provider(x.c,key).models.map(nameFor),
      ...models(x.c).filter(m=>m.startsWith(key+'/')).map(m=>m.slice(key.length+1))]);
    const authorized=items.every(x=>grant(x.c,key).keys&&provider(x.c,key).auth!=='none'),encrypt=authorized&&secure()&&items.every(x=>x.c.publicKey);
    if(creating&&!sharedModels.length)throw Error('所选设备没有共同授权的模型。');
    if(creating&&!sources.every(p=>p.create))throw Error('新增服务需要单独一批，不能同时修改其他设备上的已有服务。');
    const preserve=items.every(x=>grant(x.c,key).urls.includes(provider(x.c,key).baseUrl));
    const apis=['openai-completions','openai-responses','openai-chatgpt-responses','anthropic-messages',
      'google-generative-ai','google-interactions','google-vertex','github-copilot',
      'bedrock-converse-stream','ollama','pi-messages','azure-openai-responses'];
    const protocol=optionsFor(apis,creating?'请选择协议':'保留现有设置');
    const credentials=creating?option('rotate',actions.rotate):option('keep',actions.keep)+(encrypt?option('rotate',actions.rotate):'')+(authorized&&secure()&&sources.every(p=>p.keySource!=='none')?option('clear',actions.clear):'');
    const message=hasProfile?'独立认证档案可能优先于服务商密钥。此处只修改服务商配置，不会更新该档案。禁止切换地址。':!authorized?'未获本机密钥管理权限。':!secure()?'密钥操作需要 HTTPS 或本机回环地址。':!encrypt?'请等待执行机上报加密公钥。':'更换地址必须同时设置新密钥。原密钥不会随地址转移。';
    return {
      fields:`<label>请求地址<select name="baseUrl" ${!preserve?'required':''} ${hasProfile?'disabled':''}>
          ${optionsFor(urls,preserve?'保留各机当前地址':'请选择共同授权的地址')}</select></label>
        <p>仅可选择执行机本机授权的完整地址。${esc(message)}</p>
        <label>API 协议<select name="api" ${creating?'required':''}>${protocol}</select></label>
        <label>密钥操作<select name="keyAction">${credentials}</select></label>
        <label>模型参数<select name="modelId" ${sharedModels.length?'':'disabled'} ${creating?'required':''}>${option('',creating?'请选择模型':sharedModels.length?'选择要调整的模型':'没有共同可调整的模型')}
          ${sharedModels.map(m=>option(m,m+(sources.some(p=>!p.models.some(x=>x.id===m))?' · 有设备将新增':''))).join('')}</select></label>
        <div id="dcLimits" class="dcGrid" hidden></div>
        <p>仅可调整已有模型或添加本机允许的模型。新增前请核对服务端是否支持该 ID 和指定的上下文大小。</p>`,
      mount(){
        const model=editForm.elements.modelId,endpoint=editForm.elements.baseUrl,action=editForm.elements.keyAction;
        model.onchange=()=>{
          const list=sources.map(p=>p.models.find(m=>m.id===model.value));
          const params=$('#dcLimits');params.hidden=!model.value;
          params.innerHTML=!model.value?'':Object.keys(limitFields).slice(0,3).map(k=>
            numeric(k,limitFields[k],10000000,list,m=>m?.[k])).join('')+
            `<label>推理<select name="reasoning">${option('','保留现有设置')}${option('true','开启')}${option('false','关闭')}</select></label>`;
        };
        endpoint.onchange=()=>{if(encrypt&&endpoint.value&&sources.some(p=>p.baseUrl!==endpoint.value))action.value='rotate';};
      },
      change(d){
        const change={type:'provider',id:key,keyAction:d.get('keyAction')};
        if(d.get('baseUrl')&&sources.some(p=>p.baseUrl!==d.get('baseUrl')))change.baseUrl=d.get('baseUrl');
        if(d.get('api')&&sources.some(p=>p.api!==d.get('api')))change.api=d.get('api');
        if(!change.baseUrl&&!preserve)throw Error('请先核对每台设备的请求地址授权。');
        if(change.baseUrl&&hasProfile)throw Error('存在独立认证，无法切换服务地址。');
        if(change.baseUrl&&change.keyAction!=='rotate')throw Error('更换地址需同时授权并设置新密钥。');
        if(change.keyAction==='rotate'){
          if(!encrypt)throw Error(message);
          if(new Set(sources.map(p=>change.baseUrl||p.baseUrl)).size!==1)throw Error('同一密钥只能下发至相同的请求地址，请分批操作。');
        }
        if(change.keyAction==='clear'&&!(authorized&&secure()))throw Error(message);
        if(d.get('modelId')){
          const id=d.get('modelId'),model={id,...numberChanges(d,['contextWindow','contextTokens','maxTokens'])};
          if(d.get('reasoning'))model.reasoning=d.get('reasoning')==='true';
          for(const p of sources){
            const m={...p.models.find(x=>x.id===id),...model};
            if(m.contextWindow&&(m.contextTokens>m.contextWindow||m.maxTokens>m.contextWindow))throw Error('上下文上限和最大输出不能超过上下文窗口。');
          }
          if(sources.some(p=>{
            const old=p.models.find(m=>m.id===id);
            return !old||Object.keys(model).some(k=>model[k]!==old[k]);
          }))change.model=model;
        }
        if(!change.api&&!change.baseUrl&&!change.model&&change.keyAction==='keep')throw Error('请先调整至少一个参数。');
        return change;
      }
    };
  }
  function macEditor(){
    return {
      fields:`<label>保持唤醒时长<select name="awake" required>${option('','请选择时长')}
        ${[15,30,60,120,240,480].map(m=>option(m,m+' 分钟')).join('')}${option('0','结束 ClawPool 临时防休眠')}</select></label>
        <p>只影响空闲时系统休眠。Worker 退出后此设置失效，屏幕锁定和永久电源设置保持不变。</p>`,
      change:d=>({type:'mac',action:{awakeMinutes:Number(d.get('awake'))}})
    };
  }

  function validate(items,type,key){
    if(!live())throw Error('连接已中断，请恢复连接并重新核对。');
    for(const x of items){
      const n=findNode(x.id);
      if(!n||x.identity!==identity(n)||issue(n,x.c,type,key))throw Error(changed);
    }
  }
  function start(type,key,items){
    validate(items,type,key);
    if(type==='provider'&&!items.every(x=>grant(x.c,key).urls.includes(provider(x.c,key).baseUrl))&&
      (!intersect(items,x=>grant(x.c,key).urls).length||!items.every(x=>grant(x.c,key).keys&&x.c.publicKey&&provider(x.c,key).auth!=='none')))
      throw Error('没有可共同授权的地址与密钥范围，请按当前地址分批操作。');
    const builder=type==='provider'?providerEditor(items,key):type==='runtime'?runtimeEditor(items):macEditor();
    const names=items.map(x=>label(findNode(x.id))).join('、');
    const summary=x=>{
      if(type!=='provider')return '';
      const p=provider(x.c,key);
      return `<p>${esc(x.id)} · ${esc(endpointFor(p))}<br>${esc(p.api||'默认协议')} · ${esc(keyFor(p))}</p>`;
    };
    edit('调整'+reasons[type]+(key?' · '+key:''),`<div class="dcDialog" id="dcForm">
      <div class="dcTargets"><b>${esc(names)}</b>${items.map(summary).join('')}</div>
      <p>空白字段保留各设备原有设置，下一步将逐台预览。</p>
      ${builder.fields}</div>`,'预览变更',d=>{
      validate(items,type,key);
      const change=builder.change(d);
      review(change,items);
      return false;
    });
    builder.mount?.();
  }
  const fmt=x=>Array.isArray(x)?x.join(' → ')||'无':typeof x==='boolean'?onOff(x):value(x);
  const diff=(name,a,b)=>`<div class="dcDiff"><dt>${esc(name)}</dt><dd>${esc(fmt(a))} → <b>${esc(fmt(b))}</b></dd></div>`;
  function preview(change,item){
    const {c}=item,rows=[];
    let endpoint='';
    if(change.type==='runtime'){
      for(const k in runtimeFields)if(k in change)rows.push(diff(runtimeFields[k],c.claw.defaults[k],change[k]));
    }else if(change.type==='provider'){
      const p=provider(c,change.id);
      endpoint=`<p>请求地址 · <b>${esc(change.baseUrl||endpointFor(p))}</b></p>`;
      if(change.baseUrl)rows.push(diff('请求地址',p.baseUrl,change.baseUrl));
      if(change.api)rows.push(diff('协议',p.api,change.api));
      rows.push(diff('密钥',keyFor(p),actions[change.keyAction]));
      if(p.profile)endpoint+='<p class="dcReason">独立认证档案保留不变，可能优先于服务商密钥。</p>';
      if(change.model){
        const m=p.models.find(x=>x.id===change.model.id);
        rows.push(diff('模型',m?.id||'新增',change.model.id));
        for(const k in limitFields)if(k in change.model)rows.push(diff(limitFields[k],m?.[k],change.model[k]));
      }
    }else{
      const time=change.action.awakeMinutes;
      rows.push(diff('防休眠',c.mac.awakeUntil>pool.now?'截至 '+date(c.mac.awakeUntil):'未生效',time?time+' 分钟':'停止'));
    }
    return `<div class="dcPreview"><strong>${esc(label(findNode(item.id)))}</strong>${endpoint}<dl>${rows.join('')}</dl></div>`;
  }
  function review(change,items){
    const rotate=change.keyAction==='rotate',clear=change.keyAction==='clear';
    const notice=clear?'移除该服务的 API 密钥配置可能中断调用。其他认证来源需单独管理。':
      rotate?'请核对目标设备和最终请求地址。新密钥使用各机公钥分别加密，原值不可查看。':'';
    edit('确认更新 · '+items.length+' 台',`<div class="dcDialog" id="dcConfirm">
      <h3>${reasons[change.type]} ${esc(change.id||'')}</h3>
      <div class="dcReviews" tabindex="0">${items.map(x=>preview(change,x)).join('')}</div>
      ${notice?`<p class="notice">${notice}</p>`:''}
      ${rotate?`<label>新 API 密钥<input type="password" autocomplete="new-password" spellcheck="false" autocapitalize="off"
          required maxlength="2048" id="dcKey" placeholder="仅用于本次加密下发"></label>`:''}
      <p>每台设备会独立核对授权和配置版本，请在批次中核查结果。${change.type!=='mac'?'部分 OpenClaw 设置需重启网关才能生效。':''}</p>
    </div>`,'确认下发',async()=>{
      if(operationUnconfirmed())return false;
      validate(items,change.type,change.id);
      const form=$('#dcConfirm');
      const targets=items.map(({id,c,diagnosisRevision})=>({node:id,revision:c.revision,...(diagnosisRevision?{diagnosisRevision}:{})}));
      const input=$('#dcKey');
      if(rotate){
        const bytes=new TextEncoder().encode(input.value);
        const invalid=bytes.length<8||bytes.length>2048||/\s/u.test(input.value);
        input.value='';
        try{
          if(invalid)throw Error('新密钥需为 8 至 2048 字节且不含空白。');
          if(!secure())throw Error('请在安全连接中设置密钥。');
          input.disabled=true;
          for(const [i,target] of targets.entries()){
            if(!editor.open||!form.isConnected||!live())throw Error(changed);
            try{target.seal=await seal(items[i],change,bytes);}
            catch{throw Error('本机浏览器无法用目标设备的公钥加密，请核对授权和公钥。');}
          }
        }finally{input.disabled=false;bytes.fill(0);}
      }
      if(!editor.open||!form.isConnected||!live())return false;
      validate(items,change.type,change.id);
      const result=await submitOperation({kind:'config.apply',nodes:items.map(x=>x.id)},{change,targets});
      if(result&&current()){
        openOperationBatch(result.batchId);
        return '已提交 '+items.length+' 台配置变更，请核对设备回执。';
      }
    });
  }
  async function seal({id,c},change,bytes){
    // Use separate ephemeral keys per device. Do not give the credential field
    // a form name or put the plaintext in operation history, URLs or storage.
    const label=new TextEncoder().encode(JSON.stringify(['clawpool-key-v1',id,c.revision,change.id,change.baseUrl||'',change.api||'']));
    const to64=b=>btoa(String.fromCharCode(...new Uint8Array(b)));
    const rsa=await crypto.subtle.importKey('spki',Uint8Array.from(atob(c.publicKey),ch=>ch.charCodeAt(0)),
      {name:'RSA-OAEP',hash:'SHA-256'},false,['encrypt']);
    const aes=await crypto.subtle.generateKey({name:'AES-GCM',length:256},true,['encrypt']);
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const data=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:label},aes,bytes);
    const raw=new Uint8Array(await crypto.subtle.exportKey('raw',aes));
    try{
      const wrapped=await crypto.subtle.encrypt({name:'RSA-OAEP',label},rsa,raw);
      return {wrapped:to64(wrapped),iv:to64(iv),data:to64(data)};
    }finally{raw.fill(0);}
  }
  get('Node').onchange=e=>{if(findNode(e.target.value))location.hash='management/configuration/'+encodeURIComponent(e.target.value);};
  get('Reload').onclick=load;
  view.onclick=e=>{
    const b=e.target.closest('button');
    if(!b||b.disabled||!current()||b.id==='dcReload')return;
    if(b.dataset.dcTab){category=b.dataset.dcTab;paint();if(category==='verify')load();return;}
    if(b.dataset.verifyAction)return reconcileField(b.dataset.field,b.dataset.verifyAction);
    if(b.id==='dcGuide')return info('在执行机上授权',`<p>用运行 OpenClaw 的普通用户，在 Worker 安装目录双击「配置执行机.command」，开启受限管理并核对模型允许名单。双击「执行机控制台.command」，进入「设备配置授权 → 编辑授权」。</p>
      <p>如需新增独立服务，请先在模型允许名单中添加 <code>clawpool-xxx/model</code> 并重新检测，再授权该服务的 HTTPS 请求地址与密钥管理。</p>
      <p>找不到「设备配置授权」？rc.64 的本机控制台需要单独更新一次。即使后台 Worker 已升级，也请按「版本与升级」中的说明运行新版「启用远程升级.command」。</p>
      <p>模型、密钥与 Mac 设置都有独立的本机授权范围。配置只显示密钥来源。已有密钥不回传，地址变更需同时设置新密钥。</p>
      <a href="#management/versions">查看 Worker 版本与升级 ${icon('next')}</a>`);
    if(!live()||operationUnconfirmed())return;
    if(b.dataset.dcCommand)return commandEditor([id],b.dataset.dcCommand);
    const {dcEdit:type,dcId:key,dcMode:mode}=b.dataset;
    if(!type||error||loading)return;
    try{
      if(mode==='many')scope(type,key);
      else start(type,key,[{id,c:config,identity:seen}]);
    }catch{toast(changed);}
  };
  return ()=>{
    if(!current())return;
    if(!id)id=pool.nodes[0]?.id;
    const node=findNode(id),signature=identity(node);
    if(document.hidden&&$('#warning').hidden)return;
    if(!live()){
      if(!disconnected){
        disconnected=true;connection++;readNo++;loading=false;
        if($('#dcKey'))$('#dcKey').value='';
        if(editor.open&&$('#dcConfirm, #dcForm, #dcSelect'))$('#editError').textContent='连接中断，请关闭窗口，恢复后重新核对设备配置。';
      }
      paint();return;
    }
    disconnected=false;
    if(seen!==signature){readNo++;loading=false;seen=signature;config=null;diagnosis=null;error='';next=0;}
    if(node&&!loading&&!editor.open&&(Date.now()>=next||!error&&lastChecked!==observed(node)))load();
    if(!loading||!config)paint();
  };
}

// Each page reads compact summaries only. A failed group invalidates the whole view.
function renderVerification(panel){
  if(panel.refreshChecks)return panel.refreshChecks();
  const owner=pool.user.id,token=activeToken;
  const valid=()=>panel.isConnected&&canOpen('management')&&owner===pool.user.id&&token===activeToken&&
    sessionStorage.getItem(tokenKey)===token&&location.hash.split('/')[1]==='verification';
  const labels={attention:'需处理',offline:'离线',waiting:'应用中',partial:'证据不全',observed:'未发现差异'};
  const rank=Object.keys(labels);
  let busy=false,stamp=0,snapshot=[],offset=0,revision='',error='',generation=0,reading='';
  const identity=()=>JSON.stringify(pool.nodes.map(n=>[n.id,n.machine?.fingerprint,pool.enrollmentRefs?.[n.id],
    n.online,n.machine?.gateway,n.openCommand?.id,n.openCommand?.status,n.delivery?.blocked,n.delivery?.fault,
    n.slotCeiling,n.cap,n.setupPending,n.workerVersion,n.agents]));
  panel.innerHTML=`<section class="panel dcSection" id="dcOverview">
    <div class="dcLine"><h2>集群配置核验</h2><button type="button" id="dcSync">${icon('refresh')} 刷新核验</button></div>
    <p>汇总最近一次心跳与配置报告。打开设备核对保存值、运行证据及变更记录。未发现差异不代表所有服务都已验证。</p>
    <div class="dcLine"><label>查找设备<input id="dcSearch" type="search" placeholder="设备名称或节点 ID"></label>
      <label>核验状态<select id="dcFilter"><option value="">全部状态</option>${rank.map(k=>option(k,labels[k])).join('')}</select></label></div>
    <p id="dcScan" role="status"></p><div id="dcRows"></div>
    <div class="dcActions"><button id="dcPrev" type="button">上一页</button><button id="dcNext" type="button">下一页</button></div>
  </section>`;
  const el=key=>panel.querySelector('#dc'+key);
  function paint(){
    if(!valid())return;
    const q=el('Search').value.trim().toLowerCase(),state=el('Filter').value;
    const matches=snapshot.filter(r=>(!state||r.state===state)&&[r.node,findNode(r.node)?.name].join(' ').toLowerCase().includes(q));
    if(!busy&&operationOnline()&&!error)offset=Math.min(Math.max(offset,0),Math.max(0,Math.floor((matches.length-1)/20)*20));
    el('Sync').disabled=busy||!operationOnline();
    el('Prev').disabled=busy||!operationOnline()||!!error||offset===0;
    el('Next').disabled=busy||!operationOnline()||!!error||offset+20>=matches.length;
    el('Scan').textContent=!operationOnline()?'连接中断，恢复后自动核验。':error|| (busy?'正在核对设备…':
      '核验于 '+date(stamp)+' · 共 '+snapshot.length+' 台，需处理 '+snapshot.filter(r=>r.state==='attention').length+
      ' 台，离线 '+snapshot.filter(r=>r.state==='offline').length+' 台 · 当前筛选 '+matches.length+' 台');
    update(el('Rows'),!operationOnline()||error?'':matches.slice(offset,offset+20).map(r=>{
      const n=findNode(r.node);
      if(!n)return '';
      const text=r.issues.join(' · ')||({waiting:'等待设备回执',partial:'核对 Worker 版本和配置报告'})[r.state]||'打开查看运行证据';
      return `<article class="dcFleetRow"><div><strong>${esc(agentWithId(n.name,n.id))}</strong>
        <small>${r.checkedAt?'探测于 '+date(r.checkedAt):'暂无探测时间'}</small></div>
        <div><span class="dcFlag" data-level="${r.state}">${labels[r.state]}</span></div>
        <div>${esc(text)}${r.exceptions?' · '+r.exceptions+' 项例外':''}
          ${r.lastChange?'<small>上次变化 '+date(r.lastChange)+'</small>':''}</div>
        <a href="#management/configuration/${esc(r.node)}/verify" aria-label="查看核验 · ${esc(agentWithId(n.name,n.id))}">查看核验 ${icon('next')}</a></article>`;
    }).join('')||(busy?'':'<p>没有匹配的设备。</p>'));
  }
  async function load(){
    if(!valid()||busy||!operationOnline())return;
    busy=true;error='';paint();
    const seq=++generation,start=identity(),ids=pool.nodes.map(n=>n.id),next=[];
    reading=start;
    const outdated=()=>!valid()||!operationOnline()||seq!==generation||start!==identity();
    try{
      for(let i=0;i<ids.length;i+=50){
        if(outdated())return;
        const nodes=ids.slice(i,i+50);
        const {items}=await request('device-config/overview',{nodes});
        if(items?.length!==nodes.length||items.some((r,j)=>r.node!==nodes[j]||!rank.includes(r.state)))throw Error();
        next.push(...items);
      }
      if(outdated())return;
      revision=start;
      snapshot=next.sort((a,b)=>rank.indexOf(a.state)-rank.indexOf(b.state)||a.node.localeCompare(b.node));
    }catch{
      if(!outdated()){error='核验报告不完整，请检查连接并刷新。';snapshot=[];revision=start;}
    }finally{
      if(seq===generation){
        busy=false;
        if(outdated()){revision='';snapshot=[];if(valid())panel.refreshChecks();}
        else {stamp=Date.now();paint();}
      }
    }
  }
  el('Sync').onclick=load;
  el('Search').oninput=el('Filter').onchange=()=>{offset=0;paint()};
  el('Prev').onclick=()=>{offset-=20;paint()};
  el('Next').onclick=()=>{offset+=20;paint()};
  panel.refreshChecks=()=>{
    if(!valid())return;
    if(!operationOnline()){
      generation++;busy=false;revision='';snapshot=[];paint();return;
    }
    const state=identity();
    if(busy&&reading!==state){generation++;busy=false;revision='';}
    const changed=revision!==state;
    if(changed)snapshot=[];
    if(!busy&&(changed||Date.now()-stamp>30000))load();
    paint();
  };
  panel.refreshChecks();
}
