'use strict';
function renderStudio(){
  if(page!=='studio'||!canOpen('studio')||$('#studio')?.here?.())return;
  const host=$('#content'),owner=pool.user.id,token=activeToken,hash=location.hash;
  views.delete(host);
  host.innerHTML=`<div id="studio"><p id="stAlert" role="alert">正在读取画布…</p><div id="stTop"></div>
    <div id="stBody" class="panel"><aside id="stShelf"></aside><section id="stCanvas">
      <header id="stTools"></header><div id="stView" tabindex="0" aria-label="工作流画布，拖动节点调整位置">
        <div id="stSize"><div id="stPlane"></div></div></div><footer id="stHint"></footer></section><section id="stProps"></section></div>
    <dialog id="stDialog" aria-labelledby="stHeading"></dialog></div>`;
  const root=$('#studio'),el=id=>root.querySelector('#st'+id),dlg=el('Dialog');
  const here=()=>root.isConnected&&hash===location.hash&&page==='studio'&&owner===pool?.user.id&&
    token===activeToken&&token===sessionStorage.getItem(tokenKey)&&canOpen('studio');
  root.here=here;
  const categories=[
    ['调用能力',['agent','model','knowledge','browser','http']],
    ['流程控制',['condition','loop','parallel','join','timer','subflow']],
    ['交付与审核',['approval','file','notify']]
  ];
  const kinds={agent:['智能体','agentsIcon',0],model:['模型直连','ocIcon',0],knowledge:['知识检索','roleIcon',1],
    browser:['浏览器','searchIcon',1],http:['HTTP 接口','plug',1],condition:['条件分支','controls',2],loop:['循环处理','refresh',2],
    parallel:['并行','flow',2],join:['汇合','orgIcon',2],timer:['定时','clock',2],subflow:['子工作流','copy',2],
    approval:['人工审批','people',3],file:['文件','file',1],notify:['站内通知','bell',0]};
  const statuses={active:'执行中',pending:'未开始',job:'等待回执',timer:'等待时间',children:'子流程执行中',sending:'发送中',
    approval:'等待审批',skipped:'已跳过',done:'已完成',failed:'需处理',stopped:'已停止'};
  const tips={agent:'按设备和智能体 ID 派单。任务回执可在任务中心查看。',model:'由调度端直连模型中心，计入发起人额度。仅管理员可选。',
    knowledge:'按关键词检索前五条资料并保留版本。限 600 字，未命中返回空文本。',browser:'需已启用浏览器技能、支持工具记录的 Worker。独占桌面，未收到工具回执将暂停。',
    http:'以 POST 发送输入，限管理员选用已配置的接口。接口在调度端 CLAWPOOL_STUDIO_ENDPOINTS 设置。',
    condition:'按条件将原文传给命中或未命中分支。在下游设置连线。',loop:'每行创建一个子流程，最多 10 行。按输入顺序汇总返回值。',
    parallel:'将输入同时传递给多个下游节点。实际并发遵循设备空闲情况和额度。',join:'等待所有上游完成或跳过，按连线顺序合并有效结果。',
    timer:'等待到指定时间后继续。指定时刻已过则立即执行。',subflow:'按指定版本执行，返回各末端结果。子流程内不能再嵌套子流程或循环。',
    approval:'暂停并等待发起人复核，同意后继续，拒绝将停止整个流程。',file:'读取固定版本，或保存到文件管理。复制支持二进制文件。',notify:'将内容发送到本人的画布通知，可从运行记录打开。'};
  const times=t=>new Date(t).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
  const btn=(op,label,id='',cls='')=>`<button type="button" data-st="${op}" data-key="${esc(id)}" class="${cls}">${esc(label)}</button>`;
  const glyph=k=>`<i class="stColor${kinds[k][2]}">${icon(kinds[k][1])}</i>`;
  const key=()=>Array.from(crypto.getRandomValues(new Uint32Array(4)),v=>v.toString(16).padStart(8,'0')).join('');
  const narrow=()=>matchMedia('(max-width:760px)').matches;
  let draft,selected,run,choices,list,dirty=false,busy=false,link='',zoom=1,drag,poll,serial=0,formKey='';
  const node=id=>draft.nodes.find(n=>n.id===id);
  const current=()=>node(selected);
  const err=e=>{if(here())(dlg.open?el('Error'):el('Alert')).textContent=e?.message||'';};
  const runLabel=r=>r.name+' · v'+r.version+(r.single?' · 单节点 '+r.single:'');
  const label=n=>choices[n.type]?.find(x=>x.id===n.target&&x.guard===n.guard)?.label;
  async function call(op,d={},id){
    if(!here()||!operationOnline())throw Error('连接或账号已变化，请核对登录状态');
    const result=await request('studio/'+op,d,id);
    if(!here())throw Error('页面或账号已切换');
    return result;
  }
  function modal(heading,html){
    formKey=key();
    dlg.innerHTML=`<header><h2 id="stHeading">${esc(heading)}</h2>${btn('close','关闭')}</header><p id="stError" role="alert"></p>${html}`;
    if(!dlg.open)dlg.showModal();
  }
  const templates=[
    ['异常分流','按关键词判断是否需要人工复核，汇合后发送站内通知。','condition',[
      ['condition','检查是否异常',30,176,[],{mode:'contains',value:'异常'}],
      ['approval','复核异常内容',284,76,[1]],['notify','记录正常结果',284,282,[-1]],
      ['join','汇总处理意见',540,176,[2,3]],['notify','发送最终结果',790,176,[4],{template:'处理完成\n{{data}}'}]]],
    ['双人会审','并行分派到两个智能体，汇合意见后交由人工审批。需选择接收人。','parallel',[
      ['parallel','分发评审材料',28,175,[]],['agent','核对事实',284,76,[1],{template:'请核对材料中的事实及依据。\n{{input}}'}],
      ['agent','排查风险',284,282,[1],{template:'请指出以下材料中可能遗漏的风险。\n{{input}}'}],
      ['join','整理两份意见',538,175,[2,3],{template:'事实核对\n{{n2}}\n\n风险排查\n{{n3}}'}],['approval','负责人审核',786,175,[4]]]],
    ['制度问答','从指定知识库检索资料，交给智能体核对依据并回复。','knowledge',[
      ['knowledge','检索制度',32,142,[]],['agent','依据资料回答',282,142,[1],{template:'问题 {{input}}\n请注明来源。资料不足时请说明。\n{{data}}'}],['notify','接收答复',532,142,[2]]]],
    ['审批归档','人工复核后另存为带运行编号的文件，随后通知发起人。','file',[
      ['approval','核对正文',32,142,[]],['file','保存文本',282,142,[1],{mode:'save',filename:'审批-{{run}}.txt'}],['notify','通知归档结果',532,142,[2]]]]
  ];
  function reset(i){
    const t=templates[i];
    const nodes=t?t[3].map(([type,name,x,y,from,opts],j)=>({id:'n'+(j+1),type,name,x,y,
      from:from.map(k=>({id:'n'+Math.abs(k),...(t[3][Math.abs(k)-1][0]==='condition'?{when:k>0?'yes':'no'}:{})})),...opts})):[];
    if(i===3)nodes[1].space=choices.spaces[0]?.id;
    openDraft({name:t?.[0]||'未命名流程',nodes},false);
  }
  function openDraft(value,changed){
    clearTimeout(poll);serial++;run=null;draft=value;dirty=changed;selected=draft.nodes[0]?.id||'';link='';
    draw();fit();
  }
  function draw(){
    const target=run||draft;
    const count=list.inbox.filter(r=>!r.seen).length;
    el('Top').innerHTML=`<div>${btn('open','我的画布')}${btn('new','新建')}${btn('market','模板市场')}${btn('history','版本记录')}</div>
      <div>${btn('inbox','通知'+(count?' · '+count:''))}${btn('runs','运行记录')}<a href="#workflows">常规工作流 ↗</a></div>`;
    el('Shelf').innerHTML=run?`<h3>执行轨迹</h3>${run.nodes.filter(n=>run.states[n.id]).map(n=>`
      <button data-st="select" data-key="${n.id}" aria-pressed="${selected===n.id}">${glyph(n.type)}<span>${esc(n.name)}<small>${statuses[run.states[n.id].status]}</small></span></button>`).join('')}`:
      categories.map(([title,types])=>`<h3>${title}</h3>${types.map(k=>`<button type="button" data-st="add" draggable="true" data-key="${k}">${glyph(k)}${kinds[k][0]}</button>`).join('')}`).join('');
    el('Tools').innerHTML=`<div>${run?`<b>${esc(runLabel(run))}</b>`:`<input id="stName" aria-label="流程名称" value="${esc(draft.name)}" maxlength="72">`}
      <small id="stVersion">${run?statuses[run.status]:draft.version?'v'+draft.version:'草稿'}</small></div><div>${run?`
        ${run.parent?btn('detail','返回主流程',run.parent):''}${btn('back','返回编辑')}${!run.parent&&['active','failed'].includes(run.status)?btn('stop','停止'):''}`:
        btn('save','保存版本')+btn('run','运行流程','','primary')}</div>`;
    el('Hint').innerHTML=`<span id="stHelp"></span><div>${btn('minus','−')}${btn('fit','适应')}${btn('plus','＋')}</div>`;
    graph();props();
  }
  function graph(){
    const all=draft.nodes,plane=el('Plane'),view=el('View');
    const w=Math.max(view.clientWidth/zoom,...all.map(n=>n.x+212));
    const h=Math.max(view.clientHeight/zoom,...all.map(n=>n.y+124));
    Object.assign(el('Size').style,{width:Math.floor(w*zoom)+'px',height:Math.floor(h*zoom)+'px'});
    Object.assign(plane.style,{width:w+'px',height:h+'px',transform:'scale('+zoom+')'});
    const paths=all.flatMap(n=>n.from.map(e=>{
      const a=node(e.id);if(!a)return '';
      const x=a.x+182,y=a.y+45,b=n.x,t=n.y+45,k=Math.max(32,Math.abs(b-x)/2);
      const color=e.when==='yes'?'#17866b':e.when==='no'?'#b25c24':'#758fbf';
      return `<path d="M${x},${y} C${x+k},${y} ${b-k},${t} ${b-5},${t}" fill="none" stroke="${color}" stroke-width="2"/>
        <path d="M${b-12},${t-5} l10 5 -10 5Z" fill="${color}"/>
        ${e.when?`<text x="${(x+b)/2}" y="${(y+t)/2-8}" fill="${color}" stroke="#f6f9fe" stroke-width="5" paint-order="stroke" font-size="14" text-anchor="middle">${e.when==='yes'?'是':'否'}</text>`:''}`;
    })).join('');
    plane.innerHTML=`<svg class="stWires" width="${w}" height="${h}" aria-hidden="true">${paths}</svg>`+all.map(n=>{
      const state=run?.states[n.id],desc=run?statuses[state?.status]||'本次未运行':label(n)||n.target&&'需重新选择资源'||
        (n.type==='condition'?n.value:n.type==='file'?n.filename:n.type==='timer'?n.mode==='at'?times(+n.value):n.value+' 秒':'');
      return `<button data-node="${n.id}" type="button" aria-pressed="${selected===n.id}" data-state="${state?.status||''}">
        <span>${glyph(n.type)}${kinds[n.type][0]}<small>${n.id}</small></span><strong>${esc(n.name)}</strong>
        <small>${esc(desc||(n.from.length?n.from.map(e=>e.id).join(' + '):'流程输入'))}</small></button>`;
    }).join('')+(!all.length?`<div class="stEmpty"><b>添加第一个节点</b><p>点选节点或拖到画布上，也可以从模板开始。</p>${btn('market','浏览模板')}</div>`:'');
    for(const b of plane.querySelectorAll('[data-node]')){
      const n=node(b.dataset.node);b.style.left=n.x+'px';b.style.top=n.y+'px';
    }
    el('Help').textContent=link?'请选择下游节点 · 再点原节点取消':Math.round(zoom*100)+'% · '+all.length+' 个节点 · '+(run?'点击查看变量':'点击配置，拖动排列');
    if(!run)el('Version').textContent=(draft.version?'v'+draft.version:'草稿')+(dirty?' · 未保存':'');
  }
  function fit(){
    const v=el('View');
    zoom=narrow()?0.86:Math.min(1,Math.max(0.52,Math.min(v.clientWidth/Math.max(1,...draft.nodes.map(n=>n.x+210)),
      v.clientHeight/Math.max(1,...draft.nodes.map(n=>n.y+110)))));
    graph();v.scrollTo(0,0);
  }
  const opt=(value,name,on)=>`<option value="${esc(value)}"${on?' selected':''}>${esc(name)}</option>`;
  const field=(n,k,name,options,empty)=>`<label>${name}<select data-field="${k}">${empty?option('',empty):''}
    ${options.map(x=>opt(x.id,x.label,n[k]===x.id&&(k!=='target'||n.guard===x.guard))).join('')}</select></label>`;
  const textField=(n,k,name,len=120)=>`<label>${name}<input type="text" data-field="${k}" value="${esc(n[k]||'')}" maxlength="${len}"></label>`;
  const modes=(n,rows)=>field(n,'mode','操作',Object.entries(rows).map(([id,label])=>({id,label})));
  const block=(title,s)=>`<h4>${title}</h4><pre>${esc(s||'（空）')}</pre>`;
  function config(n){
    let extra='';
    if(n.type==='condition')extra=modes(n,{contains:'包含文字',equals:'完全等于',above:'数值大于',missing:'内容为空'})+
      (n.mode==='missing'?'':textField(n,'value',n.mode==='above'?'数值':'匹配文字'));
    if(n.type==='timer'){
      const date=new Date(+n.value||0);
      extra=modes(n,{delay:'延迟执行',at:'指定时刻'})+(n.mode==='delay'?textField(n,'value','延迟秒数'):
        `<label>本地时间<input type="datetime-local" data-field="at" value="${n.value?new Date(+date-date.getTimezoneOffset()*60000).toISOString().slice(0,16):''}"></label>`);
    }
    if(n.type==='file')extra=modes(n,{read:'读取文本',copy:'跨目录复制',save:'保存文本'});
    if(choices[n.type]&&!(n.type==='file'&&n.mode==='save')){
      extra+=field(n,'target',{knowledge:'检索知识库',agent:'接收智能体',model:'渠道与模型',browser:'设备、智能体与技能',http:'业务接口',
        loop:'每行执行的流程',subflow:'子流程版本',file:'来源文件 · 固定版本'}[n.type],choices[n.type],
        choices[n.type].length?'请选择':'暂无可用选项');
      if(n.target&&!label(n))extra+='<p>原资源已变更，请刷新后重新选择。</p>';
    }
    if(n.type==='file'&&n.mode!=='read')extra+=field(n,'space','保存空间',choices.spaces,'请选择空间')+
      field(n,'folder','目标文件夹',choices.folders.filter(f=>f.space===n.space),'空间根目录')+
      textField(n,'filename','文件名')+'<small>用 {{run}} 插入运行编号，避免同名冲突。</small>';
    return extra;
  }
  function report(n){
    const s=run.states[n.id];
    if(!s)return '<p>单节点调试未运行此节点。</p>';
    return `<b class="stStatus">${statuses[s.status]}${s.branch?' · '+(s.branch==='yes'?'是':'否'):''}</b>
      ${s.due?`<small>到时继续 · ${times(s.due)}</small>`:''}
      ${s.error?`<p class="stWarn">${esc(s.error)}</p>`:''}
      ${s.job?`<a href="#jobs/${s.job}">任务回执 ↗</a>`:''}
      ${s.request?`<small>请求号 ${esc(s.request)}</small>`:''}
      ${s.tools?.length?`<small>调用工具 · ${esc(s.tools.join('、'))}</small>`:''}
      ${s.children?`<small>${s.blocked?'请进入子流程核查异常':'点击查看子流程'}</small>
        <div>${s.children.map((id,i)=>btn('detail','第 '+(i+1)+' 项',id)).join('')}</div>`:''}
      ${run.redacted?'<p>来源已变更或授权失效，内容已隐藏。</p>':`
        ${s.input!==undefined?block('实际输入',s.input):''}${s.output!==undefined?block('节点输出',s.output):''}
        ${s.sources?.length?`<details><summary>来源与版本</summary>${block('版本引用',JSON.stringify(s.sources,null,2))}</details>`:''}
        ${s.history?.length?`<details><summary>重试记录</summary>${block('先前请求',JSON.stringify(s.history,null,2))}</details>`:''}
        ${s.status==='approval'?`<div>${btn('approve','同意继续','','primary')}${btn('reject','拒绝并停止')}</div>`:''}
        ${s.status==='failed'?btn('retry','核查后重试'):''}
        ${s.approved?`<small>已由 ${esc(s.approved)} 通过</small>`:''}`}`;
  }
  function props(){
    const n=current(),p=el('Props');
    if(!n){p.innerHTML='<h3>节点设置</h3><p>选中节点后，在这里设置输入、接收人和下游连线。</p>';return;}
    const sources=draft.nodes.filter(x=>x!==n&&!n.from.some(e=>e.id===x.id));
    p.innerHTML=`<header>${glyph(n.type)}<b>${kinds[n.type][0]}</b><small>${n.id}</small></header>
      ${run?`<h3>${esc(n.name)}</h3>${report(n)}`:`
      ${textField(n,'name','节点名称',72)}${config(n)}<small>${tips[n.type]}</small>
      <h4>上游连线</h4><section>${n.from.map(e=>{
        const src=node(e.id);
        return `<div><span>${e.id} · ${esc(src.name)}</span>${src.type==='condition'?`<select aria-label="条件分支" data-when="${e.id}">${opt('yes','是',e.when==='yes')}${opt('no','否',e.when==='no')}</select>`:''}${btn('unlink','移除',e.id)}</div>`;
      }).join('')||'<small>接收流程输入</small>'}</section>
      ${sources.length?`<select id="stSource" aria-label="添加上游"><option value="">＋ 添加上游</option>${sources.map(x=>option(x.id,x.id+' · '+x.name)).join('')}</select>`:''}
      ${n.type==='file'&&n.mode!=='save'?'':`<label>输入模板<textarea rows="3" maxlength="4000" data-field="template" placeholder="{{data}}">${esc(n.template||'')}</textarea></label>
      <small>{{input}} 原始输入　{{data}} 上游结果</small>
      <div>${['input','data',...n.from.map(e=>e.id)].map(k=>btn('var','{{'+k+'}}',k)).join('')}</div>`}
      <div>${btn('link',link?'取消连线':'连接下游')}${btn('single','调试此节点')}${btn('remove','删除')}</div>`}`;
  }
  function add(type,x,y){
    if(draft.nodes.length>=32)throw Error('最多 32 个节点');
    let i=1;while(node('n'+i))i++;
    const src=current(),id='n'+i,from=src?[{id:src.id,...(src.type==='condition'?{when:'yes'}:{})}]:[];
    const opts=({file:{mode:'read'},timer:{mode:'delay',value:'60'},condition:{mode:'contains'}})[type];
    const n={id,type,name:kinds[type][0],from,x:x??Math.min((src?.x??-224)+252,4000),y:y??src?.y??130,...opts};
    while(draft.nodes.some(x=>Math.abs(x.x-n.x)<182&&Math.abs(x.y-n.y)<92)&&n.y<3850)n.y+=130;
    draft.nodes.push(n);dirty=true;link='';focusNode(id);
  }
  function wire(from,to){
    const src=node(from),dest=node(to);link='';
    if(!src||!dest||from===to||dest.from.some(e=>e.id===from)){graph();props();return;}
    const stack=[src],seen=new Set();
    while(stack.length){
      const m=stack.pop();
      if(m===dest){graph();props();throw Error('不能创建循环连线，请使用循环节点');}
      if(!seen.has(m)){seen.add(m);stack.push(...m.from.map(e=>node(e.id)));}
    }
    const no=src.type==='condition'&&draft.nodes.some(n=>n.from.some(e=>e.id===from&&e.when==='yes'));
    dest.from.push({id:from,...(src.type==='condition'?{when:no?'no':'yes'}:{})});
    dirty=true;focusNode(to);
  }
  function focusNode(id){
    selected=id;
    if(run)draw();else{graph();props();}
    const v=el('View'),n=node(id);
    if(n)v.scrollTo(Math.max(0,(n.x+91)*zoom-v.clientWidth/2),Math.max(0,(n.y+45)*zoom-v.clientHeight/2));
    if(narrow())el('Props').scrollIntoView({block:'nearest'});
  }
  function input(e){
    const t=e.target,k=t.dataset.field,n=current();
    if(run||!here()||busy)return;
    if(t.id==='stName')draft.name=t.value;
    else if(t.id==='stSource'){if(t.value)wire(t.value,n.id);return;}
    else if(t.dataset.when)n.from.find(x=>x.id===t.dataset.when).when=t.value;
    else if(k&&n){
      if(k==='at')n.value=t.value?String(new Date(t.value).getTime()):'';
      else n[k]=t.value;
      if(k==='target')n.guard=choices[n.type].find(x=>x.id===t.value)?.guard;
      if(k==='space')delete n.folder;
      if(k==='mode'){
        delete n.value;
        if(n.type==='timer'&&n.mode==='delay')n.value='60';
        if(n.type==='file')for(const field of ['target','guard','folder','space','filename','template'])delete n[field];
      }
      if(t.tagName==='SELECT')props();
    }else return;
    dirty=true;graph();
  }
  root.addEventListener('input',e=>{if(e.target.tagName!=='SELECT')input(e);});
  root.addEventListener('change',e=>{if(e.target.tagName==='SELECT')try{input(e);}catch(e){err(e);}});
  async function reload(){
    list=await call('list');choices=list.choices;
  }
  // Keep only unresolved writes in this page's authenticated session. A read
  // after a confirmed start may fail independently of the start itself.
  const pending=new Map();
  async function submit(op,body){
    if(!operationOnline())throw Error('请在连接恢复后再提交。');
    const signature=JSON.stringify([op,body]);
    const attempt=pending.get(signature)||{key:key(),op,body};
    pending.set(signature,attempt);
    try{
      attempt.result??=await call(op,body,attempt.key);
    }catch(e){
      if(e.status&&e.status<500&&e.status!==408){pending.delete(signature);throw e;}
      throw Error(op==='save'?'保存结果未确认，请到「我的画布」核对，或原样重试。':
        '执行结果未确认，请核对「运行记录」。本页原样重试不会重复运行，修改输入将另行执行。');
    }
    if(op==='start'){
      try{await detail(attempt.result.id);}
      catch{throw Error('已启动流程 '+attempt.result.id.slice(0,8)+'，详情暂时不可用。原样重试只会重新读取详情。');}
    }
    pending.delete(signature);
    return attempt.result;
  }
  async function save(){
    const result=await submit('save',{base:draft.history?.[0]?.id||draft.id,name:draft.name,nodes:draft.nodes});
    draft={...draft,...result,history:[result]};dirty=false;
    draw();
    try{await reload();}
    catch{throw Error('已保存 v'+draft.version+'，列表刷新失败。请重新打开「我的画布」核对。'+(dlg.open?'本次尚未启动流程。':''));}
  }
  function confirmRun(single){
    if(!draft.nodes.length)throw Error('请先添加节点');
    const nodes=single?[current()]:draft.nodes;
    modal(single?'单节点调试':'运行流程',`<p>${dirty||!draft.id?'将先保存一个新版本。':''}会真实执行以下节点，可能派单、产生费用、写文件或向已配置的服务发送输入。${single?'仅运行此节点，所有上游变量均使用本次输入。':''}</p>
      <section>${nodes.map(n=>`<div>${glyph(n.type)}<span>${esc(n.name)}<small>${esc(label(n)||kinds[n.type][0])}</small></span></div>`).join('')}</section>
      <label>本次输入<textarea id="stInput" rows="4" maxlength="16000" placeholder="填写任务或粘贴数据，不要填写密钥"></textarea></label>
      ${btn('execute','确认执行',single,'primary')}`);
    const prior=!dirty&&[...pending.values()].reverse().find(x=>x.op==='start'&&x.body.version===draft.id&&x.body.single===single);
    if(prior){
      el('Input').value=prior.body.input;
      err(Error((prior.result?'已启动，原样确认只重新读取详情。':'上次执行结果未确认，原样重试不会重复运行。')+'修改输入将另行执行。'));
    }
  }
  let readWarning='';
  function watch(){
    clearTimeout(poll);
    if(!here()||!run||run.status!=='active')return;
    poll=setTimeout(async()=>{
      if(!here()||!run)return;
      if(dlg.open||busy)return watch();
      const id=run.id,seq=serial;
      const current=()=>here()&&!dlg.open&&!busy&&seq===serial&&run?.id===id;
      try{
        const next=await call('detail',{id});
        if(current()){
          if(readWarning&&el('Alert').textContent===readWarning)err();
          readWarning='';
          if(next.revision!==run.revision||!!next.redacted!==!!run.redacted){
            run=next;draw();
            if(run.status!=='active')await reload();
          }
        }
      }catch(e){
        if(current()){
          readWarning=run.status!=='active'?'详情已更新，暂时无法刷新列表。':
            e.status?e.message:'运行状态暂未同步，正在自动重试。';
          err(Error(readWarning));
        }
      }
      if(seq===serial)watch();
    },2600);
  }
  async function detail(id,step){
    const result=await call('detail',{id});
    clearTimeout(poll);serial++;dlg.close();
    run=result;draft={id:run.versionId,name:run.name,version:run.version,nodes:run.nodes};dirty=false;link='';
    selected=step||run.single||run.nodes.find(n=>['failed','approval'].includes(run.states[n.id]?.status))?.id||run.nodes[0].id;
    draw();fit();watch();
  }
  function listModal(op){
    const box=(title,rows)=>modal(title,`<section>${rows.join('')||'<p>暂无记录</p>'}</section>`);
    if(op==='market')box('模板市场',templates.map(([name,desc,type],i)=>`
      <div>${glyph(type)}<span>${name}<small>${desc}</small></span>${btn('use','使用模板',i)}</div>`));
    if(op==='open')box('我的画布',list.flows.map(f=>`<div><span>${esc(f.name)}<small>v${f.version} · ${times(f.created)}</small></span>${btn('load','打开',f.id)}${btn('clone','复制',f.id)}</div>`));
    if(op==='runs')box('运行记录',list.runs.map(r=>`<div><span>${esc(runLabel(r))}<small>${times(r.created)} · ${statuses[r.status]} · ${r.id.slice(0,8)}</small></span>${btn('detail','查看',r.id)}</div>`));
    if(op==='inbox')box('画布通知',list.inbox.map(m=>`<div>${glyph('notify')}<span>${esc(list.runs.find(r=>r.id===m.run)?.name||m.run.slice(0,8))} · ${m.step}
      <small>${times(m.at)} · ${m.seen?'已读':'未读'}</small></span>${btn('read','查看结果',m.id)}</div>`));
  }
  async function act(op,id){
    if(op==='close'){dlg.close();return;}
    if(op==='select'){focusNode(id);return;}
    if(op==='add')return add(id);
    if(op==='fit')return fit();
    if(op==='plus'||op==='minus'){zoom=Math.min(1.6,Math.max(0.35,zoom+(op==='plus'?0.1:-0.1)));return graph();}
    if(op==='link'){link=link?'':selected;graph();props();return;}
    if(op==='var'){
      const t=el('Props').querySelector('textarea');
      t.setRangeText('{{'+id+'}}',t.selectionStart,t.selectionEnd,'end');t.focus();
      current().template=t.value;dirty=true;graph();return;
    }
    if(op==='remove'||op==='unlink'){
      if(op==='remove'){
        id=selected;draft.nodes=draft.nodes.filter(n=>n.id!==id);
        selected=draft.nodes[0]?.id||'';
      }
      for(const n of op==='remove'?draft.nodes:[current()])n.from=n.from.filter(e=>e.id!==id);
      link='';dirty=true;graph();props();return;
    }
    if(op==='save'){await save();el('Alert').textContent='已保存 v'+draft.version;return;}
    if(op==='run'||op==='single')return confirmRun(op==='single'?selected:'');
    if(op==='execute'){
      const input=el('Input').value;
      if(dirty||!draft.id)await save();
      return submit('start',{version:draft.id,input,single:id,confirmed:true});
    }
    if(['stop','approve','reject','retry'].includes(op)){
      const note={stop:'将停止后续节点并撤销待领取任务。已发出的请求和运行中任务可能继续。',approve:'请核对节点输入，通过后将继续执行下游步骤。',
        reject:'拒绝将停止整个流程，已完成的操作会保留。',retry:'可能重复计费或重复操作。请先到原系统核实执行结果，确认可以重新发送。'};
      modal(({stop:'停止流程',approve:'同意审批',reject:'拒绝审批',retry:'重试节点'})[op],
        `<p>${note[op]}</p>${['approve','reject'].includes(op)?block('待核对内容',run.states[selected].input):''}
          ${btn('decide','确认',op,'primary')}`);return;
    }
    if(op==='decide'){
      await call(id==='reject'?'approve':id,{id:run.id,step:selected,revision:run.revision,accept:id==='approve',confirmed:true},formKey);
      return detail(run.id,selected);
    }
    if(['market','open','runs','inbox'].includes(op)){await reload();listModal(op);return;}
    if(op==='history'){
      if(!draft.id)throw Error('请先保存第一个版本');
      const v=await call('version',{id:draft.id});
      modal('版本记录',`<p>打开历史版本后重新保存，即可将其恢复为新版本。原版本和运行记录保留。</p><section>${v.history.map(h=>`
        <div><span>v${h.version} · ${esc(h.name)}<small>${times(h.created)}</small></span>${btn('load','打开此版',h.id)}</div>`).join('')}</section>`);
      return;
    }
    if(dirty&&!confirm('离开会丢弃未保存的修改，确定继续吗？'))return;
    if(op==='read'){
      const msg=list.inbox.find(m=>m.id===id);
      await call('seen',{id},formKey);msg.seen=1;
      return detail(msg.run,msg.step);
    }
    if(op==='detail')return detail(id);
    if(op==='new'||op==='use'){dlg.close();reset(op==='use'?+id:-1);return;}
    if(['load','back','clone'].includes(op)){
      const v=await call('version',{id:id||draft.id});
      dlg.close();
      openDraft(op==='clone'?{name:v.name.slice(0,65)+' 副本',nodes:v.nodes}:v,op==='clone'||v.history[0].id!==v.id);
    }
  }
  dlg.oncancel=e=>{if(busy)e.preventDefault();};
  root.onclick=async e=>{
    if(busy||!here()||drag)return;
    const card=e.target.closest('[data-node]'),button=e.target.closest('[data-st]');
    if(!button&&!card)return;
    err();
    if(card){
      try{if(link)wire(link,card.dataset.node);else focusNode(card.dataset.node);}catch(e){err(e);}
      return;
    }
    busy=true;
    const lock=dlg.open?dlg:el('Body');
    lock.inert=true;
    lock.setAttribute('aria-busy','true');
    try{
      await act(button.dataset.st,button.dataset.key);
    }catch(e){err(e);}
    finally{lock.inert=false;lock.removeAttribute('aria-busy');busy=false;}
  };
  el('Shelf').ondragstart=e=>{
    const b=e.target.closest('[draggable]');
    if(b&&!run)e.dataTransfer.setData('application/x-clawpool-node',b.dataset.key);
  };
  const view=el('View');
  view.ondragover=e=>{if(!run)e.preventDefault();};
  view.ondrop=e=>{
    e.preventDefault();
    if(run||busy||!here())return;
    const type=e.dataTransfer.getData('application/x-clawpool-node');
    if(!Object.hasOwn(kinds,type))return;
    const rect=el('Plane').getBoundingClientRect();
    try{add(type,clamp((e.clientX-rect.left)/zoom-90),clamp((e.clientY-rect.top)/zoom-45));}catch(e){err(e);}
  };
  const clamp=v=>Math.min(4000,Math.max(0,Math.round(v)));
  view.onpointerdown=e=>{
    const b=e.target.closest('[data-node]');
    if(!b||run||link||busy||!e.isPrimary||e.button!==0)return;
    const n=node(b.dataset.node);
    drag={n,pointer:e.pointerId,x:n.x,y:n.y,left:e.clientX,top:e.clientY};
  };
  view.onpointermove=e=>{
    if(!drag||drag.pointer!==e.pointerId)return;
    if(!drag.moved&&Math.hypot(e.clientX-drag.left,e.clientY-drag.top)<6)return;
    if(!drag.moved)view.setPointerCapture(e.pointerId);
    selected=drag.n.id;drag.moved=true;dirty=true;
    drag.n.x=clamp(drag.x+(e.clientX-drag.left)/zoom);
    drag.n.y=clamp(drag.y+(e.clientY-drag.top)/zoom);
    graph();
  };
  view.onpointerleave=()=>{if(!drag?.moved)drag=null;};
  view.onpointerup=view.onpointercancel=view.onlostpointercapture=()=>{if(drag?.moved)props();drag=null;};
  reload().then(async()=>{
    const id=hash.split('/')[1];
    err();
    if(id)await detail(id);
    else if(list.flows.length)openDraft(await call('version',{id:list.flows[0].id}),false);
    else reset(0);
  }).catch(e=>{if(here()){err(e);el('Top').innerHTML=btn('reload','重新加载');root.onclick=()=>{root.remove();renderStudio();};}});
}
