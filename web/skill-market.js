'use strict';

// Templates do not enter the enterprise catalog until an administrator reviews
// a specific revision. No installer, dependency hook, URL fetch or HTML preview.
function renderSkillMarket(){
  if(page!=='skillMarket'||!canOpen(page))return;
  if($('#smHome')?.here?.())return $('#smHome').tick();
  const root=$('#content'),hash=location.hash,owner=pool.user.id,token=activeToken;
  const [,slug,version,extra]=hash.split('/');
  views.delete(root);
  root.innerHTML=`<div id="smHome"><div id="smAlert" role="status">正在读取技能…</div><div id="smPage"></div>
    <dialog id="smDialog" aria-labelledby="smHeading"></dialog></div>`;
  const home=$('#smHome'),el=k=>home.querySelector('#sm'+k),dialog=el('Dialog'),screen=el('Page');
  const here=home.here=()=>home.isConnected&&location.hash===hash&&page==='skillMarket'&&pool?.user.id===owner&&canOpen(page)&&
    activeToken===token&&token===sessionStorage.getItem(tokenKey);
  const templates=[
    ['brief','会议纪要','协作','从会议记录提取决策、分歧、负责人和截止时间，形成可追踪的行动清单。',
      '按议题列出结论，并引用发言或时间戳。区分已决定和待讨论事项。用表格列出行动、负责人、期限和依赖。原文没有说明的项目标记为待确认，不代发消息。'],
    ['research','竞品调研','市场','按统一维度整理竞品材料，比较定价、功能和用户反馈，标注证据缺口。',
      '确认目标用户和产品范围。按功能、价格、交付和反馈整理对照表，每个结论注明来源和资料日期。区分事实和推断，汇总仍需验证的三项假设。'],
    ['weekly','经营周报','运营','按本周进展、目标差距和交付风险整理经营数据，输出管理摘要。',
      '核对统计周期和单位，列出目标、实际和差异。所有计算标明依据；缺失数字留空并标注。最后按紧急程度列出下周行动、负责人和待决策问题。'],
    ['contract','合同初审','法务','定位合同中的付款、履约、违约和终止条款，生成供专业人员复核的清单。',
      '按条款编号列出原文、义务主体、关键期限和可能的歧义。对缺少的条款单列说明。只提出复核问题，不替当事人做法律判断或签署文件。'],
    ['quality','交付检查','质量','将交付物逐条对照验收要求，标记已满足、待补证和需返工的项目。',
      '把验收要求拆成可以独立核查的条目。对照交付内容给出证据位置和判断，缺少证据时说明需要补充什么。优先列出阻碍交付的问题。'],
    ['feedback','客户反馈归类','服务','合并重复反馈，按影响范围和紧急程度归类，为产品和客服团队整理待办事项。',
      '移除不必要的个人信息。按场景和问题聚类，保留匿名来源编号并统计去重数量。区分故障、体验问题与建议。输出受影响范围、优先级依据和需要跟进的问题。']
  ].map(([id,title,category,description,body])=>({slug:'cp-'+id,title,category,description,body:'# '+title+'\n\n'+body,origin:'ClawPool',license:'Apache-2.0',changes:'导入内置模板',status:'template'}));
  const status={template:'内置模板',review:'待审核',released:'已发布',withdrawn:'已下架'};
  const phases={missing:'未安装',ready:'可用',blocked:'策略或依赖受限',unlisted:'已安装，发现待核实',unavailable:'工作区未核实',conflict:'同名或本机有变动'};
  const ops={scan:'检查',install:'分发',remove:'移除'};
  const operation={queued:'排队中',running:'进行中',done:'完成',failed:'失败',review:'待核查',cancelled:'已取消'};
  const idOk=s=>/^cp-[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(s)&&s.length<=56;
  const badge=(label,k='')=>`<span class="smBadge sm-${k}">${esc(label)}</span>`;
  const button=(key,title,cls='',attr='')=>`<button type="button" data-sm="${key}" class="${cls}" ${attr}>${title}</button>`;
  const link=(s,v)=>'#skillMarket/'+s+(v?'/'+v:'');
  const query=slug?{slug,...(version?{version:Number(version)}:{})}:{};
  let data,items=[],selected=new Set(),working=false,loading=false,last=0,retry,filter='';
  const tip=s=>{el('Alert').textContent=s;};
  const error=e=>{if(here())(dialog.open&&el('Error')?el('Error'):el('Alert')).textContent=e.message||String(e);};
  const keyOf=(n,a)=>n.id+'/'+a.id;
  const hashOf=s=>`<code title="${esc(s)}">${esc(s?.slice(0,12))}</code>`;
  const mark=item=>{
    const colors=['blue','sea','violet','gold','plum','sky'],icons=['jobs','usage','roleIcon','certShield','controls','people'];
    const index=Math.max(0,templates.findIndex(t=>t.slug===item.slug));
    return `<span class="smMark sm-${colors[index]}">${icon(icons[index])}</span>`;
  };
  async function get(action,body,key){
    if(!here()||!operationOnline())throw Error('登录或连接状态变化，请刷新后再试');
    const result=await request('skill-market/'+action,body,key);
    if(!here())throw Error('页面已切换');
    return result;
  }
  const pending=()=>data?.operations?.some(x=>['queued','running'].includes(x.status));
  home.tick=()=>{
    if(!dialog.open&&!working&&!loading&&slug&&data&&Date.now()-last>(pending()?2100:30000)&&
      (!home.contains(document.activeElement)||pending()&&!el('Device')?.matches(':focus'))&&!document.hidden)load(true).catch(error);
  };
  async function load(quiet=false){
    if(loading)return;
    if(extra!==undefined||slug!==undefined&&!idOk(slug)||version!==undefined&&!/^[1-9]\d{0,6}$/.test(version))throw Error('请核对技能 ID 与版本');
    loading=true;
    try{
      const next=await get('view',query);
      if(quiet&&dialog.open)return;
      data=next;last=Date.now();tip('');
      if(slug)detail(quiet);else catalog();
    }finally{loading=false;}
  }
  function catalog(){
    items=[...data.catalog,...templates.filter(t=>!data.catalog.some(x=>x.slug===t.slug))];
    const categories=[...new Set(items.map(x=>x.category))];
    screen.innerHTML=`<div class="smTop panel">
      <div class="smLine"><div class="smTitle">${icon('plug')}<h2>企业技能库</h2>
        <span>${data.catalog.length} 项技能 · ${data.catalog.filter(x=>x.available).length} 项可分发</span></div>
        <div class="smActions">${button('refresh','刷新')}${button('new',icon('file')+' 新建或导入','primary')}</div></div>
      <div class="smFilters"><label>${icon('searchIcon')}<input id="smSearch" type="search" placeholder="搜索技能、来源或 ID" aria-label="搜索技能、来源或 ID"></label>
        <select id="smCategory" aria-label="分类">${option('','所有分类')}${categories.map(c=>option(c,c)).join('')}</select>
        <select id="smStatus" aria-label="发布状态">${option('','全部状态')}${Object.entries(status).map(x=>option(...x)).join('')}</select></div>
      </div>
      <div class="smLine"><h3 id="smCount"></h3><small>模板仅提供指令原文，审核发布后才能分发</small></div>
      <div id="smCards"></div>
      <details class="panel"><summary>如何让智能体使用新技能？</summary><p>提交技能说明 → 阅读原文并发布 → 选择设备和智能体 → 检查工作区 → 确认分发。执行机需安装 rc.93 或更新版本，在「执行机控制台 → 管理与升级 → 远程管理授权」单独勾选技能市场。若技能已安装但受限，请在设备详情中核对技能范围。</p></details>`;
    for(const id of ['Search','Status','Category'])el(id).oninput=cards;
    cards();
  }
  function cards(){
    const q=el('Search').value.trim().toLowerCase(),k=el('Status').value,c=el('Category').value;
    const visible=items.filter(x=>(!k||k===x.status)&&(!c||x.category===c)&&
      [x.title,x.slug,x.description,x.origin,x.category].join(' ').toLowerCase().includes(q));
    el('Count').textContent='技能与模板 · '+visible.length;
    el('Cards').innerHTML=visible.map(x=>`<article class="panel">
      <div class="smLine"><div class="smTitle">${mark(x)}<div><h3>${esc(x.title)}</h3><small>${esc(x.category)} · ${esc(x.origin)}</small></div></div>
      ${badge(status[x.status],x.status)}</div><p>${esc(x.description)}</p>
      <div class="smLine smFoot"><span>${esc(x.slug)}${x.version?' · v'+x.version:''}</span>
      ${x.status==='template'?button('template','使用模板','',`data-slug="${x.slug}"`):`<a href="${link(x.slug)}">${x.status==='review'?'审核版本':'查看详情'} ↗</a>`}</div>
      ${x.available&&x.available!==x.version?`<a href="${link(x.slug,x.available)}">可分发版本 v${x.available} ↗</a>`:''}</article>`).join('')||
      '<div class="panel">没有符合条件的技能，请调整筛选。</div>';
  }
  function detail(quiet){
    const {item:x,history,operations,devices}=data;
    const old=quiet&&el('Text')?.open,open=old||x.status==='review';
    const previous=history.find(h=>h.version<x.version);
    screen.innerHTML=`<div class="smLine"><a href="#skillMarket">← 全部技能</a><div class="smActions">
      <select aria-label="切换版本" id="smVersion">${history.map(h=>option(h.version,'v'+h.version+' · '+status[h.status])).join('')}</select>
      ${button('refresh','刷新')}</div></div>
      <div class="panel smTop">
        <div class="smLine"><div class="smTitle">${mark(x)}<h2>${esc(x.title)}</h2>${badge(status[x.status],x.status)}</div>
          <div class="smActions">${button('edit','新建版本')}${x.status!=='withdrawn'?button('withdraw',x.status==='released'?'下架版本':'撤回审核'):''}
          ${x.status==='review'?button('release','审核发布','primary'):''}</div></div>
        <p>${esc(x.description)}</p>
        <div class="smFacts"><span>${esc(slug)} · v${x.version}</span><span>${esc(x.category)} / ${esc(x.origin)}</span>
          <span>许可 · ${esc(x.license)}</span><span>SHA-256 ${hashOf(x.checksum)}</span></div>
        <details id="smText" ${open?'open':''}><summary>指令原文与版本记录 · ${history.length}</summary>
          <p>${esc(x.changes)} · ${esc(x.actor)} 提交于 ${date(x.createdAt)}${x.reviewer?' · '+esc(x.reviewer)+' 于 '+date(x.decidedAt)+' 处理':''}</p>
          <pre>${esc(x.body)}</pre><small>完整摘要 · ${esc(x.checksum)}</small>
          <div class="smActions">${previous?button('compare','与 v'+previous.version+' 对照'):''}${button('export','导出 SKILL.md')}</div>
          ${history.map(h=>`<div class="smLine smHistory"><a href="${link(slug,h.version)}">v${h.version} · ${status[h.status]}</a>
            <span>${esc(h.changes)}</span><small>${esc(h.actor)} · ${date(h.createdAt)}</small></div>`).join('')}
        </details></div>
      <section class="panel smTop"><div class="smLine"><h2>分发到智能体</h2><div class="smActions"><small>${devices.length} 台设备 · ${devices.filter(n=>n.ready).length} 台已就绪</small>${devices.some(n=>!n.authorized)?'<a href="#management/versions">版本与升级 ↗</a>':''}</div></div>
        <div class="smNote">${x.status==='released'?'选中目标后先检查工作区。分发 v'+x.version+' 可安装、更新或回退到本版。':'当前版本不能分发。请选择已发布的版本，或先完成审核。'}检查结果有效期 10 分钟。</div>
        <div class="smLine"><div class="smActions"><input id="smDevice" type="search" aria-label="筛选设备或智能体" placeholder="设备、分组或智能体">${button('all','选中筛选结果')}${button('needed','只选待安装或更新')}${button('clear','清空')}</div>
        <small id="smTotal"></small></div>
        <div id="smTargets"></div><div class="smLine"><small id="smHint"></small>
        <div class="smActions">${button('scan','检查工作区')}${button('remove','移除技能')}${button('install','分发 v'+x.version,'primary')}</div></div>
        <details><summary>执行机授权与状态说明</summary><p>在目标 Mac 上使用 rc.93 或更新版本的 Worker，打开受限管理，在执行机控制台的远程管理授权中勾选「技能市场」。仅列出可调度的智能体。批次最多 50 台设备，每台最多 8 个智能体。每台单独执行，结果见下方记录。</p>
        <p>工作区必须独立。发现同名文件、人工改动或其他来源时停止更改。已写入但受限时，请核对设备上的技能范围、依赖和全局开关。下架不会自动卸载。</p></details>
      </section>
      <section class="panel smTop"><div class="smLine"><h2>检查与分发记录</h2><small>最近 ${operations.length} 条</small></div>
        ${operations.map(o=>`<div class="smOp"><div><a href="#nodes/${esc(o.node)}/commands">${esc(o.node)} ↗</a><small>${esc(o.args.agents.join('、'))}</small></div>
          <div><b>${ops[o.args.action]}${o.args.version?' v'+o.args.version:''}</b><small>${esc(o.actor)} · ${date(o.updatedAt)}</small></div>
          <div>${badge(operation[o.status]||o.status,o.status)}<small>${esc(o.message)}</small></div></div>`).join('')||'<small>暂无操作。检查和分发的每台设备都会单独记录。</small>'}</section>`;
    el('Version').value=String(x.version);
    el('Version').onchange=()=>{location.hash=link(slug,el('Version').value);};
    el('Device').value=filter;
    el('Device').oninput=()=>{filter=el('Device').value;targets();};
    for(const k of selected)if(!all().some(t=>t.key===k&&t.n.ready))selected.delete(k);
    targets();
  }
  function all(){
    return data.devices.flatMap(n=>(n.agents.length?n.agents:[{id:'',name:'无可调度智能体'}]).map(a=>{
      const key=keyOf(n,a),enabled=n.ready&&!n.pending&&!!a.id;
      const row=n.report?.rows.find(r=>r.agent===a.id);
      const reason=!n.online?'设备离线':!n.managed?'未开启受限管理':!n.authorized?'需升级或授权':n.pending?'运维处理中':!a.id?'无可调度智能体':!row?'待检查':phases[row.phase];
      const visible=[key,a.name,n.group,n.name,n.department].join(' ').toLowerCase().includes(filter.trim().toLowerCase());
      return {key,n,a,enabled,visible,row,reason};
    }));
  }
  function targets(){
    const list=all().filter(t=>t.visible);
    el('Targets').innerHTML=list.map(({key,n,a,enabled,row,reason})=>`<div class="smTarget">
      <label><input type="checkbox" value="${esc(key)}" ${enabled?'':'disabled'} ${selected.has(key)?'checked':''}>
        <span>${esc(a.name||a.id)}<small>${esc(n.name||n.id)}${n.name?' · '+esc(n.id):''} / ${esc(a.id)}</small></span></label>
      <div>${badge((row?.installed?'v'+row.installed+' · ':'')+reason,enabled?row?.phase:'')}
        <small>${esc(n.group||n.department||n.workerVersion||'未知版本')}</small></div>
      <a href="#nodes/${esc(n.id)}${a.id?'/agents/'+esc(a.id):''}">设备详情 ↗</a></div>`).join('')||'<p>没有匹配的设备或智能体。</p>';
    el('Targets').onchange=e=>{
      if(!e.target.matches('input'))return;
      const c=e.target;if(c.checked)selected.add(c.value);else selected.delete(c.value);
      buttons();
    };
    buttons();
  }
  const needed=t=>t.enabled&&t.visible&&t.row&&['ready','blocked','missing'].includes(t.row.phase)&&t.row.installed<data.item.version;
  const picked=()=>all().filter(t=>selected.has(t.key));
  function buttons(){
    const a=picked(),n=new Map();
    for(const t of a)n.set(t.n.id,(n.get(t.n.id)||0)+1);
    const max=n.size>50||[...n.values()].some(count=>count>8);
    home.querySelector('[data-sm="needed"]').disabled=data.item.status!=='released'||!all().some(needed);
    const valid=a.length&&!max&&a.every(t=>t.enabled);
    const checked=valid&&a.every(t=>t.row&&!['conflict','unavailable'].includes(t.row.phase));
    const install=checked&&data.item.status==='released'&&a.every(t=>t.row.phase!=='unlisted'&&
      (t.row.installed!==data.item.version||t.row.checksum!==data.item.checksum));
    const remove=checked&&a.every(t=>t.row.installed);
    const count=a.filter(t=>!t.visible).length;
    el('Total').textContent='已选 '+n.size+' 台 / '+a.length+' 个智能体'+(count?' · '+count+' 个在筛选范围外':'');
    el('Hint').textContent=max?'最多 50 台，每台 8 个智能体':!a.length?'请勾选目标':!checked?'请检查每个目标，排除冲突或不可用的工作区':
      !install&&data.item.status==='released'?'请取消选择已是本版或发现状态异常的目标':'请核对版本及所选智能体';
    for(const [op,on] of Object.entries({scan:valid,install,remove}))home.querySelector('[data-sm="'+op+'"]').disabled=!on;
  }

  function show(title,html,label,submit){
    if(dialog.open||working)return;
    dialog.innerHTML=`<form id="smForm"><h2 id="smHeading">${esc(title)}</h2>${html}
      <p id="smError" role="alert"></p><div class="smActions">${button('cancel',label?'取消':'关闭')}
      ${label?`<button type="submit" class="primary">${esc(label)}</button>`:''}</div></form>`;
    el('Form').onsubmit=async e=>{
      e.preventDefault();
      if(!submit||working||!here())return;
      try{await submit(new FormData(el('Form')));}catch(e){error(e);}
    };
    dialog.showModal();
  }
  function edit(x={},copy=false){
    const input=(id,title,max,attr='')=>`<label>${title}<input name="${id}" value="${esc(x[id])}" maxlength="${max}" required ${attr}></label>`;
    show(copy?'新建版本 · '+x.slug:'新建技能',`
      <label>可选 · 从纯文本 SKILL.md 导入<input type="file" id="smFile" accept=".md,text/markdown"></label>
      <small>只接受独立的 Markdown 指令。仅保留 name 和 description，含其他头部字段时请先人工整理。请核实来源、授权和指令，勿放入凭据。</small>
      <div class="smPair">${input('title','显示名称',60)}${input('slug','技能 ID',56,copy?'readonly':'placeholder="cp-brief"')}
        ${input('category','分类',32)}${input('origin','来源 / 作者',120)}${input('license','使用许可',80)}
        ${input('changes','变更说明',300)}</div>
      <label>使用场景 · 提供给模型<textarea name="description" maxlength="320" required rows="2">\n${esc(x.description)}</textarea></label>
      <label>指令正文<textarea name="body" maxlength="20000" required rows="8">\n${esc(x.body)}</textarea></label>
      <small>技能 ID 以 cp- 和小写字母开头，可包含小写字母、数字及单个连字符。打包后的正文最多 32 KiB。</small>
      <label class="smAgree"><input type="checkbox" required>我已核对使用许可和指令来源</label>`,'提交审核',async fd=>{
        const spec=Object.fromEntries(['title','slug','category','origin','license','description','changes','body'].map(k=>[k,fd.get(k).trim().replace(/\r\n?/g,'\n')]));
        if(!idOk(spec.slug))throw Error('请核对技能 ID，例如 cp-weekly');
        if(!copy&&data.catalog.some(i=>i.slug===spec.slug))throw Error('该技能已存在，请在详情中选择「新建版本」');
        await send('propose',{spec,base:copy?data.history[0].version:0,confirmed:true});
      });
    if(copy)el('Form').elements.changes.value='';
    el('File').onchange=async e=>{
      const f=e.target.files[0],form=el('Form');
      if(!f)return;
      try{
        if(f.size>32768||!f.name.toLowerCase().endsWith('.md'))throw Error('请使用不超过 32 KiB 的 .md 文档');
        const source=new TextDecoder('utf-8',{fatal:true}).decode(await f.arrayBuffer());
        if(!here()||form!==el('Form')||e.target.files[0]!==f)return;
        let body=source.trim().replace(/\r\n?/g,'\n');
        const meta={};
        if(body.startsWith('---\n')){
          const end=body.indexOf('\n---\n',4);
          if(end<0)throw Error('技能头部未闭合');
          for(const line of body.slice(4,end).split('\n')){
            const match=/^(name|description):\s*(.+)$/.exec(line);
            if(!match||Object.hasOwn(meta,match[1]))throw Error('仅支持单行的 name 和 description，请检查其他字段');
            const v=match[2].trim();
            meta[match[1]]=v.startsWith('"')?JSON.parse(v):v;
            if(typeof meta[match[1]]!=='string')throw Error('名称和场景必须是文本');
          }
          body=body.slice(end+5).trim();
        }
        if(!body||/<!-- clawpool:/.test(body))throw Error('请使用从市场导出的原文，不能导入本机安装标记');
        if(meta.name&&!copy){
          const name=meta.name.startsWith('cp-')?meta.name:'cp-'+meta.name;
          if(idOk(name))form.elements.slug.value=name;
          if(!form.elements.title.value)form.elements.title.value=meta.name;
        }
        if(meta.description)form.elements.description.value=meta.description;
        form.elements.body.value=body;
        el('Error').textContent='';
      }catch(e){if(form===el('Form'))error(e);}
    };
  }
  async function send(action,body){
    if(working||loading)return;
    const signature=JSON.stringify([action,body]);
    if(retry?.signature!==signature)retry={signature,key:crypto.randomUUID()};
    working=true;
    const submit=dialog.querySelector('[type=submit]');
    if(submit)submit.disabled=true;
    try{
      const result=await get(action,body,retry.key);
      retry=null;
      if(dialog.open)dialog.close();
      if(action==='propose'){location.hash=link(result.slug,result.version);return;}
      if(action==='dispatch'&&body.op!=='scan')selected.clear();
      await load();
      if(action==='dispatch')tip('已提交'+result.ids.length+' 台设备，请在下方核对回执。批次号 '+result.batchId);
      else tip(action==='release'?'已发布，尚未分发。':'已下架。已安装的技能仍保留在设备上。');
    }finally{
      if(submit)submit.disabled=false;
      working=false;
    }
  }
  function decision(action){
    const x=data.item,release=action==='release';
    const body={slug,version:x.version,checksum:x.checksum,expected:x.status,confirmed:true};
    show((release?'发布':'撤回或下架')+' v'+x.version,`
      <b>${esc(x.title)} · ${esc(slug)}</b>
      <small>${esc(x.origin)} · ${esc(x.license)} · ${esc(x.changes)}</small>
      ${release?`<p>${esc(x.description)}</p><pre>${esc(x.body)}</pre>
        <small>SHA-256 · ${esc(x.checksum)}</small>
        <label class="smAgree"><input type="checkbox" required>我已审阅原文和许可，确认允许管理员分发本版本</label>`:
        '<p>将停止此版本后续分发并取消仍在排队的安装。已下发的操作和本机已安装的内容会保留。下架后如需恢复，请另建版本。</p>'}`,
      release?'确认发布':'确认撤回或下架',()=>send(action,body));
  }
  function dispatch(op){
    const list=picked(),groups=new Map(),scan=op==='scan',install=op==='install',x=data.item;
    for(const {n,a} of list){
      if(!groups.has(n.id))groups.set(n.id,{node:n.id,identity:n.identity,agents:[],...(scan?{}:{source:n.report?.source})});
      groups.get(n.id).agents.push(a.id);
    }
    const body={slug,op,targets:[...groups.values()],...(scan?{}:{confirmed:true}),...(install?{version:x.version,checksum:x.checksum}:{})};
    if(scan)return send('dispatch',body);
    show(install?'核对分发目标':'核对移除目标',`<b>${esc(x.title)} · ${esc(slug)} ${install?'v'+x.version:''}</b>
      <p>共 ${groups.size} 台设备、${list.length} 个智能体。逐台处理，可能部分完成。${install?'技能将影响智能体后续行为，请检查目标版本。':'移除本机已检查的版本，保留市场记录。'}</p>
      ${list.map(({key,a,row,visible})=>`<div class="smLine smHistory"><span>${esc(a.name)} · ${esc(key)}${visible?'':'（筛选范围外）'}</span>
        <b>${row.installed?'v'+row.installed:'未安装'} → ${install?(row.installed>x.version?'回退到 ':'')+'v'+x.version:'移除'}</b></div>`).join('')}
      ${install?`<small>SHA-256 · ${esc(x.checksum)}</small>`:''}`,
      install?'确认分发':'确认移除',()=>send('dispatch',body));
  }
  dialog.oncancel=e=>{if(working)e.preventDefault();};
  home.onclick=async e=>{
    const b=e.target.closest('[data-sm]');
    if(!b||!here()||working||b.disabled)return;
    const action=b.dataset.sm;
    try{
      if(action==='cancel')return dialog.close();
      if(loading)return;
      if(action==='refresh')return await load();
      if(action==='new')return edit();
      if(action==='template')return edit(templates.find(t=>t.slug===b.dataset.slug));
      if(action==='edit')return edit(data.item,true);
      if(action==='withdraw'||action==='release')return decision(action);
      if(action==='needed'){
        selected=new Set(all().filter(needed).map(t=>t.key));return targets();
      }
      if(action==='all'||action==='clear'){
        if(action==='all')for(const t of all().filter(t=>t.enabled&&t.visible))selected.add(t.key);
        else selected.clear();
        return targets();
      }
      if(['scan','install','remove'].includes(action))return await dispatch(action);
      if(action==='compare'){
        const x=data.item,v=data.history.find(h=>h.version<x.version);
        if(!v)return;
        const prior=(await get('view',{slug,version:v.version})).item;
        show('版本对照',[prior,x].map(i=>`<h3>v${i.version} · ${esc(i.changes)}</h3><p>${esc(i.description)}</p><pre>${esc(i.body)}</pre>`).join(''));
      }
      if(action==='export'){
        const x=data.item;
        const file='---\nname: '+x.slug+'\ndescription: '+JSON.stringify(x.description)+'\n---\n\n'+x.body+'\n';
        const a=document.createElement('a');
        a.href=URL.createObjectURL(new Blob([file],{type:'text/markdown'}));a.download='SKILL.md';
        a.click();setTimeout(()=>URL.revokeObjectURL(a.href),10000);
      }
    }catch(e){error(e);}
  };
  load().catch(e=>{
    error(e);
    if(here())screen.innerHTML=`<div class="smActions"><a href="#skillMarket">返回技能市场</a>${button('refresh','刷新')}</div>`;
  });
}
