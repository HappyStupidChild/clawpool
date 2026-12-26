'use strict';
function renderRemoteCenter(){
  if(page!=='remote'||!canOpen('remote'))return;
  if($('#rcHome')?.isHere?.())return $('#rcHome').check();
  const host=$('#content'),hash=location.hash,owner=pool.user.id,token=activeToken;
  views.delete(host);
  host.innerHTML=`<div id="rcHome"><div id="rcStatus" role="status">正在读取设备…</div>
    <div id="rcTools" class="panel"></div><div id="rcBody"><aside class="panel" id="rcNav"></aside><select id="rcSections" aria-label="选择远程管理功能"></select>
    <div id="rcColumn"><div id="rcPane" class="panel"></div><div class="panel" id="rcHistory"></div></div></div>
    <dialog id="rcConfirm" aria-labelledby="rcHeading"></dialog></div>`;
  const root=$('#rcHome'),el=id=>root.querySelector('#rc'+id),dlg=el('Confirm');
  const here=()=>root.isConnected&&hash===location.hash&&page==='remote'&&pool?.user.id===owner&&
    token===activeToken&&token===sessionStorage.getItem(tokenKey)&&canOpen('remote');
  const actions={enable:'启用',disable:'停用',archive:'归档',rename:'修改名称',edit:'编辑文件',open:'打开应用',add:'加入登录项',
    remove:'移除登录项',download:'下载更新',settings:'打开系统设置',scan:'读取'};
  const status={queued:'等待执行',running:'正在执行',done:'已完成',review:'待核查',failed:'未完成',cancelled:'已取消'};
  const symbols={apps:'jobs',startup:'play',network:'plug',updates:'updateIcon',storage:'server',agents:'agentsIcon',
    plugins:'controls',sessions:'clock',cron:'refresh',config:'settingsGear',workspace:'file',channels:'bell'};
  const help={
    apps:'列出设备上的应用，核对后可请求在当前桌面打开。',startup:'显示 Mac 上可管理的登录项目。首次读取可能需要在执行机允许自动化。',
    network:'按活动网口查看 IP、地址族和子网掩码。',updates:'查询 Apple 软件更新，支持下载和打开系统更新页。安装、授权和重启仍在 Mac 上完成。',
    storage:'查看系统及已挂载卷的容量和余量。',agents:'查看本机智能体和中文名。修改身份名称保留原智能体 ID。',
    workspace:'先在执行机控制台选中工作区共享，并单独允许读取指定文本。编辑还需文件共享写入和工作区编辑两项授权。',
    plugins:'读取已安装的 OpenClaw 插件。更改启用状态可能影响工具和消息收发。',
    channels:'按主配置查看已登记的消息渠道，操作将影响该渠道的所有账号。',sessions:'查看已授权智能体的原生会话摘要。仅可归档符合条件的 ClawPool 会话。',
    cron:'查看 OpenClaw 的定时任务和下次运行时间。仅可调整已授权智能体的现有计划。',config:'查看主配置的脱敏层级结构，选择本机备份可对比变化。'
  };
  let [,selected='',area='agents']=hash.split('/');
  let data,device,report,source,latest,pending,query={},filter='',busy=false,clock=0;
  const fmt=t=>new Date(t).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
  const key=()=>Array.from(crypto.getRandomValues(new Uint32Array(4)),n=>n.toString(16).padStart(8,'0')).join('');
  const btn=(op,label,index='',style='')=>`<button type="button" data-rc="${op}" data-index="${index}" class="${style}">${esc(label)}</button>`;
  const link=(href,label)=>`<a href="#${esc(href)}">${esc(label)} ↗</a>`;
  const actor=n=>n.name&&n.name!==n.id?n.name+' · '+n.id:n.id;
  const resource=()=>data.topics[area][0];
  const enabled=(n,k)=>n.scopes.includes(data.topics[k][1])&&(k!=='workspace'||n.scopes.includes('workspaceRead'));
  const reason=n=>!n?'请选择当前设备':!n.online?'设备离线，等待执行机心跳':n.setup?'请先确认接入':!n.managed?'请先在执行机开启受限管理':
    !n.supported?'请更新至支持远程管理的 Worker，并在执行机控制台核对授权':!enabled(n,area)?'当前设备未授权读取'+resource():
    n.pending?'设备有未结束的运维操作':'';
  const sameQuery=q=>q?.agent===query.agent&&q?.file===query.file&&q?.backup===query.backup;
  function warn(e){
    if(here())el(dlg.open?'Error':'Status').textContent=e?.message||'';
  }
  async function call(op,body={},id){
    if(!here()||!operationOnline())throw Error('连接或登录状态已变化，请重新核对设备');
    const result=await request('remote/'+op,body,id);
    if(!here())throw Error('页面已切换');
    return result;
  }
  let desktopPeer;
  function tools(){
    const n=findNode(selected),id=esc(selected);
    desktopPeer=n?.remoteId;
    const devices=data.devices.map(d=>option(d.id,actor(d)+(d.online?'':' · 离线'))).join('');
    el('Tools').innerHTML=`<div class="rcLine"><div class="rcPair"><select id="rcDevice" aria-label="选择设备">${devices}</select>
      <b class="${device.online?'rcGood':'rcMuted'}">${device.online?'在线':'离线'}</b>
      <small>${esc([device.department,device.group,device.workerVersion?'Worker '+device.workerVersion:'版本未上报'].filter(Boolean).join(' · '))}</small></div>
      <div class="rcPair">${n?.remoteId?`<button data-action="remoteQuick" data-id="${id}" data-peer="${esc(n.remoteId)}">${icon('workerIcon')}连接桌面</button>`:link('nodes/'+selected,'设备详情 · 设置远程桌面')}
        ${btn('refresh','刷新状态')}</div></div>
      <div id="rcLinks">${n?.remoteId?link('nodes/'+selected,'设备详情'):''}${link('drive','文件管理')}${link('skillMarket','技能市场')}${link('nodes/'+selected+'/power','电源与安全')}
        ${link('nodes/'+selected+'/location','网络与位置')}${link('nodes/'+selected+'/agents','智能体与技能')}${link('management/configuration/'+selected,'模型与配置')}
        ${link('openclaw/templates','运行模板')}${link('openclaw/moves','迁移')}${link('nodes/'+selected+'/backups','备份与恢复')}${link('nodes','分组与批量配置')}</div>`;
    el('Device').value=selected;
    el('Sections').innerHTML=Object.entries(data.topics).map(([k,[caption,group]])=>
      option(k,(group==='mac'?'Mac mini':'OpenClaw')+' · '+caption+(enabled(device,k)?'':' · 未授权'))).join('');
    el('Sections').value=area;
    el('Nav').innerHTML=['mac','claw'].map(k=>`<h3>${k==='mac'?'Mac mini':'OpenClaw'}</h3>${Object.entries(data.topics)
      .filter(([,v])=>v[1]===k).map(([t,[name]])=>`<a href="#remote/${id}/${t}" ${t===area?'aria-current="page"':''}>
      ${icon(symbols[t])}${esc(name)}<span class="${enabled(device,t)?'rcOn':''}" title="${enabled(device,t)?'已授权读取':'未授权读取'}"></span></a>`).join('')}`).join('');
  }
  function table(){
    const rows=report.rows.map((r,i)=>({...r,i})).filter(r=>[r.title,r.detail,r.state].join(' ').toLowerCase().includes(filter.toLowerCase()));
    el('Items').innerHTML=rows.map(r=>`<article><div class="rcText"><b>${esc(r.title)}</b><small>${esc(r.detail)}</small></div>
      <div class="rcPair"><span class="rcTag">${esc(r.state)}</span>${!reason(device)?r.ops.map(o=>btn(o,actions[o],r.i)).join(''):''}</div></article>`).join('')||
      `<p>${filter?'没有匹配项':area==='config'&&query.backup?'未发现差异':'本次未返回条目'}</p>`;
  }
  function pane(){
    const why=reason(device);
    const current=report&&sameQuery(report.query)&&report.identity===device.identity&&report.topic===area&&device.online;
    const items=`<div id="rcItems"></div>`;
    const locked=why||area==='workspace'&&!query.agent;
    const selectors=area==='workspace'?`<div class="rcPair"><select id="rcAgent" aria-label="工作区智能体"><option value="">选择已共享的工作区</option>
      ${device.spaces.map(s=>option(s.agent,s.agent+(s.mode==='write'?' · 可写':' · 只读'))).join('')}</select>
      <select id="rcFile" aria-label="工作区文件">${data.workspaceFiles.map(f=>option(f,f)).join('')}</select></div>`:
      area==='config'?`<select id="rcBackup" aria-label="对比配置备份">${option('','当前主配置')+device.backups.map((b,i)=>option(b,'对比备份 '+(i+1)+' · '+b)).join('')}</select>`:'';
    el('Pane').innerHTML=`<header class="rcLine"><h2>${icon(symbols[area])}${esc(resource())}</h2>
      <div class="rcPair">${!['workspace','config'].includes(area)?btn('batch','批量读取'):''}
        <button class="primary" type="button" data-rc="scan" ${locked?'disabled':''}>${current?'重新读取':'读取清单'}</button></div></header>
      <p>${esc(help[area])}</p>${selectors}
      ${why?`<div class="rcNotice"><b>${esc(why)}</b>
        ${device.pending?`<small>${esc(operationName(device.pending.kind))} · ${esc(status[device.pending.status]||device.pending.status)}　${link('nodes/'+selected+'/commands','运维记录')}</small>`:
        `<small>打开执行机控制台，找到「远程管理授权」，按需勾选清单和操作后确认节点 ID。设备心跳会自动同步。</small>
        ${link('management/versions','版本与升级')}`}</div>`:''}
      ${current?`<div class="rcLine"><b>${report.rows.length} 项</b><small>${fmt(report.expires)} 前可查看</small>
        <input type="search" id="rcFilter" aria-label="筛选清单" placeholder="搜索清单" value="${esc(filter)}"></div>
        <small>${esc(report.note||'')}</small>${report.text===undefined?'':`<pre>${esc(report.text)}</pre>`}${items}`:
        !why?`<div class="rcBlank">${icon('workerIcon')}<b>${area==='workspace'&&!query.agent?'请先选择共享的工作区':'等待读取设备报告'}</b><p>清单按需读取，最多保留 10 分钟。设备任务排空后执行。</p></div>`:''}`;
    if(area==='config')el('Backup').value=query.backup||'';
    if(area==='workspace'){el('Agent').value=query.agent||'';el('File').value=query.file||data.workspaceFiles[0];}
    if(current)table();
  }
  function history(){
    const rows=data.history.filter(x=>x.node===selected).slice(0,12);
    el('History').innerHTML=`<header class="rcLine"><h3>近期操作</h3>${link('nodes/'+selected+'/commands','全部运维记录')}</header>`+
      (rows.map(r=>`<article><div class="rcText"><b>${esc(data.topics[r.args.topic]?.[0]||r.args.topic)} · ${esc(actions[r.args.action]||r.args.action)}</b>
      <small>${fmt(r.updatedAt)} · ${esc(r.message||status[r.status]||r.status)}</small></div>
      <div class="rcPair"><span class="rcTag">${status[r.status]||esc(r.status)}</span>
      ${r.available?btn('result','查看清单',r.id):''}</div></article>`).join('')||'<p>本机还没有远程清单或变更记录。</p>');
  }
  async function load(refresh=false){
    const previous=device,old=latest;
    data=await call('view');
    if(!data.devices.length){
      report=source=null;el('Pane').replaceChildren();
      el('Tools').innerHTML='尚未接入可管理的真实设备。'+link('nodes','节点管理');el('Body').hidden=true;return;
    }
    const hidden=el('Body').hidden;
    el('Body').hidden=false;
    if(!selected)selected=data.devices[0].id;
    device=data.devices.find(n=>n.id===selected);
    if(!device){
      report=source=null;el('Pane').replaceChildren();
      el('Tools').innerHTML='目标设备已移除或无权查看。'+link('remote','返回设备选择');
      el('Body').hidden=true;return;
    }
    if(!Object.hasOwn(data.topics,area))area='agents';
    if(area==='workspace'&&!query.file)query={file:data.workspaceFiles[0],agent:device.spaces[0]?.agent||''};
    latest=data.history.find(r=>r.node===selected&&r.args.topic===area);
    if(report&&(!device.online||device.identity!==report.identity||!data.history.find(x=>x.id===source)?.available))report=source=null;
    if(latest?.available&&latest.id!==source&&(!refresh||old?.id!==latest.id||!old.available)){
      try{
        const result=await call('result',{id:latest.id});
        if(hash.split('/')[3]===latest.id&&!previous)query=result.query;
        if(sameQuery(result.query)){report=result;source=latest.id;}
      }catch{/* Expiry races are handled by a fresh scan. */}
    }
    if(!hidden&&refresh&&previous&&JSON.stringify(previous)===JSON.stringify(device)&&JSON.stringify(old)===JSON.stringify(latest)&&
      (!source||el('Items'))&&(!el('Items')||report))return;
    tools();pane();history();
  }
  const target=d=>({node:d.id,identity:d.identity});
  function show(title,body,yes,locked=false){
    dlg.innerHTML=`<h2 id="rcHeading">${esc(title)}</h2>${body}<p id="rcError" role="alert"></p>
      <div class="rcPair">${btn('cancel','取消')}<button data-rc="confirm" class="primary" ${locked?'disabled':''}>${esc(yes)}</button></div>`;
    dlg.showModal();
  }
  function edit(op,i){
    const r=report?.rows[i];
    if(reason(device)||!r?.ops.includes(op)||report.expires<=Date.now())throw Error('清单不可用，请重新读取');
    pending={key:key(),op,row:r,body:{topic:area,op,targets:[target(device)],query,ref:r.ref,source,confirmed:true}};
    const field=op==='edit'?`<label>新内容<textarea id="rcValue" rows="12" maxlength="20000">\n${esc(report.text)}</textarea></label>`:
      op==='rename'?'<label>新身份名称<input id="rcValue" maxlength="48" autocomplete="off" placeholder="保留智能体 ID"></label>':'';
    const impact={startup:'此操作更改该 Mac 的登录启动项。',channels:'此操作对该渠道的所有账号生效。请按需重载 Gateway。',
      plugins:'操作可能影响工具和消息收发。请按需重载 Gateway。',cron:'此操作改变后续的自动执行计划。',
      sessions:'将归档选中的历史会话，保留记录。',updates:'下载可能占用较多空间。安装和重启须在本机确认。',
      workspace:'原文件将在执行机本地备份。请勿写入密钥、凭据或其他机密。'};
    show(actions[op]+' · '+resource(),`<p>${esc(actor(device))} · ${esc(r.state)}</p>
      <b>${esc(r.title)}</b><p>${esc(r.detail)}</p>${field}
      <div class="rcNotice">${esc(impact[area]||help[area])}<small>执行前将再次核对本机授权和清单，结果可在近期操作中查看。</small></div>`,'确认'+actions[op]);
  }
  function batch(){
    const choices=data.devices.filter(d=>!reason(d));
    pending={key:key(),choices,op:'scan'};
    show('批量读取 · '+resource(),`<p>只显示已授权、在线且无待处理运维的设备。最多选择 50 台。</p>
      <div id="rcChoices">${choices.map((d,i)=>`<label><input type="checkbox" value="${i}">${esc(actor(d))}</label>`).join('')||'暂无符合条件的设备'}</div>`,'开始读取',!choices.length);
  }
  async function send(body,id){
    const response=await call('submit',body,id);
    if(dlg.open)dlg.close();
    pending=null;report=source=null;filter='';
    el('Status').textContent=`已提交 ${response.ids.length} 台设备，可切换设备查看各自的结果。`;
    el('Pane').replaceChildren();latest=null;
    await load();
  }
  function expireReport(){
    if(!report||report.expires>Date.now())return;
    // A batch selection is independent of the previous inventory. A draft
    // belongs to the editor, but its expired source must never be submitted.
    if(dlg.open&&!pending?.choices){
      const field=el('Value');
      if(field&&field.value!==field.defaultValue){
        pending=null;
        field.disabled=false;
        field.readOnly=true;
        dlg.querySelector('[data-rc=confirm]').disabled=true;
        el('Error').textContent='清单已过期，草稿仅供复制。请先复制内容，再关闭窗口并重新读取，核对最新内容后再编辑。';
      }else{
        dlg.close();
        el('Status').textContent='清单已过期，请重新读取后再操作。';
      }
    }
    report=source=null;pane();clock=0;
  }
  async function confirm(){
    expireReport();
    if(!dlg.open||!pending)return;
    if(!pending.sent){
      if(pending.choices){
        const targets=[...dlg.querySelectorAll('input:checked')].map(x=>target(pending.choices[x.value]));
        if(!targets.length||targets.length>50)throw Error('请选择 1 至 50 台设备');
        pending.body={topic:area,op:'scan',query:{},targets};
      }else if(el('Value')){
        const edit=pending.op==='edit',v=edit?el('Value').value:el('Value').value.trim();
        if(!v.trim()||v===(edit?report.text:pending.row.title))throw Error('内容为空或没有变化');
        pending.body.value=v;
      }
      pending.sent=true;
      dlg.querySelectorAll('input,textarea').forEach(e=>e.disabled=true);
    }
    await send(pending.body,pending.key);
  }
  async function run(fn){
    if(!here()||busy)return;
    busy=true;clock=Date.now();
    root.setAttribute('aria-busy','true');
    try{await fn();}
    catch(e){warn(e);}
    finally{busy=false;root.removeAttribute('aria-busy');}
  }
  root.onclick=e=>{
    const b=e.target.closest('[data-rc]');
    if(!b)return;
    const {rc:op,index:i}=b.dataset;
    run(async()=>{
      warn(null);
      if(op==='cancel')return dlg.close();
      if(op==='confirm')return confirm();
      if(op==='batch')return batch();
      if(op==='refresh')return load();
      if(op==='result'){
        const result=await call('result',{id:i});
        if(result.node!==selected||result.identity!==device.identity)throw Error('设备已变化，请重新读取');
        if(result.topic!==area){location.hash='remote/'+selected+'/'+result.topic+'/' + i;return;}
        report=result;source=i;query=result.query;filter='';pane();el('Pane').scrollIntoView({block:'nearest'});return;
      }
      if(op==='scan'){
        if(reason(device))throw Error(reason(device));
        return send({topic:area,op:'scan',query,targets:[target(device)]},key());
      }
      edit(op,i);
    });
  };
  dlg.oncancel=e=>{if(busy)e.preventDefault();};
  dlg.onclose=()=>{dlg.replaceChildren();pending=null;};
  root.onchange=e=>{
    const {id,value}=e.target;
    if(id==='rcSections'){location.hash='remote/'+selected+'/'+value;return;}
    if(id==='rcDevice'){location.hash='remote/'+value+'/'+area;return;}
    if(id==='rcAgent'||id==='rcFile'||id==='rcBackup'){
      query=area==='config'?value?{backup:value}:{}:{file:el('File').value,agent:el('Agent').value};
      report=source=null;filter='';pane();
    }
  };
  root.oninput=e=>{if(e.target.id==='rcFilter'&&report){filter=e.target.value;table();}};
  root.isHere=here;
  // #remote may use the first device without putting its ID in the URL.
  // Validate the active selector again when the desktop link arrives.
  root.isDesktopTarget=(id,peer)=>here()&&!el('Body').hidden&&device?.id===id&&
    selected===id&&el('Device')?.value===id&&desktopPeer===peer;
  root.check=()=>{
    // The desktop ID arrives with the node snapshot, independently of inventory.
    if(here()&&!busy&&!dlg.open&&device&&!el('Body').hidden&&desktopPeer!==findNode(selected)?.remoteId)tools();
    if(here()&&!busy)expireReport();
    if(!busy&&here()&&!dlg.open&&Date.now()-clock>(device?.pending?1200:6000))run(()=>load(true));
  };
  run(async()=>{await load();el('Status').textContent='';});
}
