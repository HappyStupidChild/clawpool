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
  const identity=n=>JSON.stringify([n?.id,n?.name,n?.machine?.fingerprint,n?.workerVersion,pool.enrollmentRefs?.[n?.id]]);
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
    if(n.delivery?.blocked)return n.delivery.fault?'回传队列异常，请检查执行机存储':'正在补传原结果，请稍后重试';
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
  const read=async nodes=>{
    const r=await request('device-config/read',{nodes});
    if(!Array.isArray(r?.items)||r.items.length!==nodes.length||
      new Set(r.items.map(i=>i.node)).size!==nodes.length||r.items.some(i=>!nodes.includes(i.node)))
      throw Error('设备报告不完整，请重新读取。');
    return new Map(r.items.map(i=>[i.node,i.configuration]));
  };
  let config,loading=false,error='',next=0,seen,category='provider',lastChecked;
  const get=key=>panel.querySelector('#dc'+key);
  panel.innerHTML=`<div id="dcView">
    <div class="panel dcTop"><div class="dcHeading">
      <label>当前设备<select id="dcNode"></select></label><div id="dcSummary"></div>
      <div class="dcActions"><button type="button" id="dcReload">${icon('refresh')}读取报告</button>
      <button type="button" data-dc-command="probe" id="dcProbe">重新探测</button></div>
    </div><div id="dcNote" role="status"></div></div>
    <div class="dcSwitch" role="navigation" aria-label="设备配置分类">${[['provider','plug','模型服务'],['runtime','controls','OpenClaw'],['mac','server','Mac 设置']].map(([tab,i,t])=>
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
        '磁盘总量':value(m.diskTotalGB,' GB'),'磁盘可用':value(m.diskFreeGB,' GB'),'系统防火墙':onOff(m.firewall),
        '自动检查更新':onOff(m.automaticChecks),'FileVault':({on:'已启用',off:'已关闭'})[power?.fileVault]||'未上报'})}
    </section>`;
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
    update(get('Note'),error?`<p class="notice">${esc(error)}</p>`:loading?'<p>正在读取设备报告…</p>':!n?'':`<p>${!n.online?'当前为上次报告。':''}
      ${config?.writable?'按本机授权调整设置。':esc(config?.reason||'仅可查看本机已上报的配置。')}
      使用「重新探测」请求新心跳。<button type="button" class="simple" id="dcGuide">授权说明</button></p>`);
    for(const btn of view.querySelectorAll('[data-dc-tab]'))btn.setAttribute('aria-pressed',String(btn.dataset.dcTab===category));
    const report=category==='mac'?config?.mac:config?.claw;
    let content;
    if(!n)content=empty(pool.nodes.length?'找不到该设备，请重新选择。':'请先接入执行机并等待心跳。');
    else if(!config)content=loading?'':empty('尚未收到详细配置。请核对 Worker 版本，旧版需先<a href="#management/versions">更新 Worker</a>。');
    else if(!report)content=empty('本次未取得'+(category==='mac'?' macOS ':' OpenClaw ')+'配置，请检查本机授权后重新探测。');
    else content=category==='provider'?providersView(n,report):category==='runtime'?runtimeView(n,report):macView(n,report);
    update(get('Body'),content);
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
    const start=identity(findNode(id));
    loading=true;error='';
    if(!config)paint();
    try{
      const data=await read([id]);
      if(!current()||identity(findNode(id))!==start)return;
      config=data.get(id);
      lastChecked=findNode(id)?.machine?.checkedAt;
    }catch{error='无法读取配置，已禁止变更。请核对连接和权限后重试。';}
    finally{loading=false;next=Date.now()+30_000;paint();}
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
    const route=optionsFor(allowed);
    const numbers=['maxConcurrent','subagentConcurrency','timeoutSeconds'].map(k=>numeric(k,runtimeFields[k],k==='timeoutSeconds'?86400:64,
      items,x=>x.c.claw.defaults[k])).join('');
    return {
      fields:`<div class="dcGrid">${numbers}</div>
        <label>默认对话模型<select name="model">${route}</select></label>
        <label>图像模型<select name="imageModel">${route}</select></label>
        <label>备用模型顺序<select name="fallbackMode">
          <option value="">保留现有设置</option>${allowed.length?option('set','按选择顺序替换'):''}${option('clear','清空备用模型')}</select></label>
        <div id="dcFallbacks" hidden><div id="dcList"></div><button id="dcAdd" type="button">${icon('add')}添加备用模型</button></div>
        <p>${allowed.length?'仅列出所选设备共同授权的模型。':'没有共同授权模型。请在执行机本机核对 WORKER_MODELS。'}</p>`,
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
        <label>模型参数<select name="modelId" ${creating?'required':''}>${option('',creating?'请选择模型':'保持不变')}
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
      const targets=items.map(({id,c})=>({node:id,revision:c.revision}));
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
    if(b.dataset.dcTab){category=b.dataset.dcTab;paint();return;}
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
    if(seen!==signature){seen=signature;config=null;next=0;}
    if(!live()&&$('#dcKey'))$('#dcKey').value='';
    if(node&&live()&&!loading&&!editor.open&&(Date.now()>=next||!error&&lastChecked!==node.machine?.checkedAt))load();
    paint();
  };
}
