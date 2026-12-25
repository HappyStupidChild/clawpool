'use strict';
function renderStudio(){
  if(page!=='studio'||!canOpen('studio')||$('#studio')?.here?.())return;
  const host=$('#content'),owner=pool.user.id,token=activeToken,hash=location.hash;
  views.delete(host);
  host.innerHTML=`<div id="studio"><p id="stAlert" role="alert">正在读取画布…</p><div id="stTop"></div>
    <div id="stBody" class="panel"><aside id="stShelf"></aside><section id="stCanvas">
      <header id="stTools"></header><div id="stEdit" role="group" aria-label="画布编辑"></div><div id="stView" tabindex="0" aria-label="工作流画布，拖动节点调整位置">
        <div id="stSize"><div id="stPlane"></div></div></div><footer id="stHint"></footer></section><section id="stProps"></section></div>
    <dialog id="stDialog" aria-labelledby="stHeading"></dialog></div>`;
  const root=$('#studio'),el=id=>root.querySelector('#st'+id),dlg=el('Dialog');
  const ownsPage=()=>root.isConnected&&page==='studio'&&owner===pool?.user.id&&
    token===activeToken&&token===sessionStorage.getItem(tokenKey)&&canOpen('studio');
  const here=()=>ownsPage()&&hash===location.hash;
  // During a cancelled history traversal a poll may arrive before the hash
  // returns. Do not replace the live editor in that one-frame interval.
  root.here=()=>here()||root.hasChanges?.();
  const categories=[
    ['调用能力',['agent','model','knowledge','browser','http']],
    ['数据处理',['transform']],
    ['流程控制',['condition','loop','parallel','join','timer','subflow']],
    ['交付与审核',['approval','file','notify']]
  ];
  const kinds={transform:['文本处理','file',1],agent:['智能体','agentsIcon',0],model:['模型直连','ocIcon',0],knowledge:['知识检索','roleIcon',1],
    browser:['浏览器','searchIcon',1],http:['HTTP 接口','plug',1],condition:['条件分支','controls',2],loop:['循环处理','refresh',2],
    parallel:['并行','flow',2],join:['汇合','orgIcon',2],timer:['定时','clock',2],subflow:['子工作流','copy',2],
    approval:['人工审批','people',3],file:['文件','file',1],notify:['站内通知','bell',0]};
  const statuses={active:'执行中',pending:'未开始',job:'等待回执',timer:'等待时间',children:'子流程执行中',sending:'发送中',
    approval:'等待审批',skipped:'已跳过',done:'已完成',failed:'需处理',stopped:'已停止'};
  const tips={transform:'先展开输入模板，再按所选方式处理。只使用本地数据，不调用模型。',agent:'按设备和智能体 ID 派单。任务回执可在任务中心查看。',model:'由调度端直连模型中心，计入发起人额度。仅管理员可选。',
    knowledge:'检索问题限 600 字。保留引用版本，未命中返回空文本。',browser:'需已启用浏览器技能、支持工具记录的 Worker。独占桌面，未收到工具回执将暂停。',
    http:'固定发送 POST JSON（input、requestId），等待 20 秒。仅限管理员使用预设接口，返回 UTF-8 文本。',
    condition:'按条件将原文传给命中或未命中分支。可在下方选择分支，或从卡片的「是」「否」出口拖线。',loop:'每个非空行创建一个子流程。超出上限整批停止，按原行序汇总结果。',
    parallel:'将输入同时传递给多个下游节点。实际并发遵循设备空闲情况和额度。',join:'等待所有上游完成或跳过，按连线顺序合并有效结果。',
    timer:'等待到指定时间后继续。指定时刻已过则立即执行。',subflow:'按指定版本执行，返回各末端结果。子流程内不能再嵌套子流程或循环。',
    approval:'由本次运行的发起人审批。展示下方模板内容，同意后传递该内容，拒绝则停止流程。',file:'读取固定版本，或保存到文件管理。复制支持二进制文件。',notify:'发送给本次发起人，显示在画布的「通知」。正文也是下游收到的输出。'};
  const times=t=>new Date(t).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
  const btn=(op,label,id='',cls='')=>`<button type="button" data-st="${op}" data-key="${esc(id)}" class="${cls}">${esc(label)}</button>`;
  const glyph=k=>`<i class="stColor${kinds[k][2]}">${icon(kinds[k][1])}</i>`;
  const key=()=>Array.from(crypto.getRandomValues(new Uint32Array(4)),v=>v.toString(16).padStart(8,'0')).join('');
  const narrow=()=>matchMedia('(max-width:760px)').matches;
  let draft,selected,run,choices,list,dirty=false,busy=false,link='',zoom=1,drag,poll,serial=0,formKey='';
  // Same-document links, Back and quick search all reach route(), but none
  // fire beforeunload. Never block a sign-out or a change of identity.
  const address=location.href,entry=window.navigation?.currentEntry;
  const discard=()=>confirm('离开会丢弃未保存的画布修改，确定继续吗？');
  root.hasChanges=()=>dirty&&!run&&ownsPage();
  root.navigating=()=>{
    if(!root.hasChanges()||location.hash===hash)return false;
    if(discard()){dirty=false;return false;}
    const current=window.navigation?.currentEntry;
    if(entry&&current&&entry.index>=0&&current.index!==entry.index){
      // Keep the preceding history entry intact when cancelling Back.
      history.go(entry.index-current.index);
    }else history.replaceState(history.state,'',address);
    return true;
  };
  const node=id=>draft.nodes.find(n=>n.id===id);
  const current=()=>node(selected);
  const err=e=>{if(here())(dlg.open?el('Error'):el('Alert')).textContent=e?.message||'';};
  const runLabel=r=>r.name+' · v'+r.version+(r.single?' · 单节点 '+r.single:'');
  const selectedResource=n=>choices[n.type]?.find(x=>x.id===n.target&&x.guard===n.guard);
  const label=n=>selectedResource(n)?.label;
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
    clearEditHistory();
    draw();fit(true);
  }
  function draw(){
    const target=run||draft;
    const count=list.inbox.filter(r=>!r.seen).length;
    const complete=run?.status==='active'&&!run.redacted&&
      Object.values(run.states).every(s=>['done','skipped'].includes(s.status))&&
      Object.values(run.states).some(s=>s.approved===owner);
    el('Top').innerHTML=`<div>${btn('open','我的画布')}${btn('new','新建')}${btn('market','模板市场')}${btn('history','版本记录')}</div>
      <div>${btn('inbox','通知'+(count?' · '+count:''))}${btn('runs','运行记录')}<a href="#workflows">按步骤派单 · 常规工作流 ↗</a></div>`;
    el('Shelf').innerHTML=run?`<h3>执行轨迹</h3>${run.nodes.filter(n=>run.states[n.id]).map(n=>`
      <button data-st="select" data-key="${n.id}" aria-pressed="${selected===n.id}">${glyph(n.type)}<span>${esc(n.name)}<small>${statuses[run.states[n.id].status]}</small></span></button>`).join('')}`:
      categories.map(([title,types])=>`<h3>${title}</h3>${types.map(k=>`<button type="button" data-st="add" draggable="true" data-key="${k}">${glyph(k)}${kinds[k][0]}</button>`).join('')}`).join('');
    el('Tools').innerHTML=`<div>${run?`<b>${esc(runLabel(run))}</b>`:`<input id="stName" aria-label="流程名称" value="${esc(draft.name)}" maxlength="72">`}
      <small id="stVersion">${run?statuses[run.status]:draft.version?'v'+draft.version:'草稿'}</small></div><div>${run?`
        ${run.parent?btn('detail','返回主流程',run.parent):''}${btn('back','返回编辑')}${complete?btn('complete','确认完成','','primary'):''}${!run.parent&&['active','failed'].includes(run.status)?btn('stop','停止'):''}`:
        btn('save','保存版本')+btn('run','运行流程','','primary')}</div>`;
    el('Edit').hidden=!!run;
    el('Edit').innerHTML=run?'':`${btn('undo','↶ 撤销')}${btn('redo','↷ 重做')}${btn('arrange','自动排版')}${btn('multi','多选')}${btn('copyNodes','复制')}${btn('deleteNodes','删除节点')}${btn('check','检查')}${btn('help','指南')}`;
    el('Hint').innerHTML=`<span id="stHelp"></span><div>${btn('minus','−')}${btn('resetZoom','100%')}${btn('fit','适应')}${btn('plus','＋')}${btn('expand',root.classList.contains('stWide')?'退出专注':'专注')}</div>`;
    graph();props();
  }
  const chosen=new Set();
  let multiple=false,branch='',insertion=null,position=-1,savedGraph='',lastTyped='',lastAt=0;
  const edits=[];
  const serialize=()=>JSON.stringify({name:draft.name,nodes:draft.nodes});
  function clearEditHistory(){
    clearWire();chosen.clear();multiple=false;link='';branch='';drag=null;insertion=null;
    savedGraph=dirty?'':serialize();lastTyped='';edits.length=0;position=-1;
  }
  function record(field){
    if(run||drag?.moved)return;
    const data=serialize(),now=Date.now(),prior=edits[position];
    if(prior?.data!==data){
      const tail=field&&field===lastTyped&&now-lastAt<850&&prior&&position===edits.length-1;
      if(!tail){edits.splice(position+1);position++;}
      edits[position]={data,selected};
      if(edits.length>60){edits.shift();position--;}
      lastTyped=field;lastAt=now;
    }else prior.selected=selected;
    dirty=data!==savedGraph;
  }
  function rewind(delta){
    const state=edits[position+delta];
    if(!state||run)return;
    clearWire();position+=delta;
    Object.assign(draft,JSON.parse(state.data));
    selected=state.selected;link='';branch='';multiple=false;chosen.clear();lastTyped='';
    draw();reveal(current());
  }
  function selection(){return wireKey?new Set():chosen.size?chosen:new Set(selected?[selected]:[]);}
  function toggleNode(id){
    clearWire();
    if(!chosen.size&&selected)chosen.add(selected);
    if(chosen.has(id))chosen.delete(id);else chosen.add(id);
    selected=[...chosen].at(-1)||'';
    graph();props();
  }
  function startLink(id,when){
    if(run||!node(id))return;
    clearWire();
    const cancel=link===id&&branch===when;
    chosen.clear();selected=id;multiple=false;
    link=cancel?'':id;branch=cancel?'':when;
    graph();props();
  }
  const exitY=(n,when)=>n.y+(when==='yes'?25:when==='no'?65:45);
  const curve=(x,y,b,t)=>{
    const k=Math.max(32,Math.abs(b-x)/2);
    return 'M'+x+','+y+' C'+(x+k)+','+y+' '+(b-k)+','+t+' '+b+','+t;
  };
  let wireKey='',changing='';
  const limitPoint=v=>Math.round(Math.max(0,Math.min(v,5000)));
  const routePoints=()=>draft.nodes.flatMap(n=>n.from.flatMap(e=>e.points||[]));
  function clearWire(){wireKey='';changing='';}
  function clearSelection(){
    clearWire();selected='';chosen.clear();multiple=false;link='';branch='';
  }
  function connection(pair){
    const [from,to]=pair.split(':'),src=node(from),dest=node(to);
    const edge=dest?.from.find(e=>e.id===from);
    return src&&edge?{src,dest,edge}:null;
  }
  function ends(src,dest,edge){
    return [{x:src.x+182,y:exitY(src,edge.when)},{x:dest.x-5,y:dest.y+45}];
  }
  function linePath(a,b,points){
    if(!points?.length)return curve(a.x,a.y,b.x,b.y);
    // Interpolate through each handle. Keep the two terminal tangents horizontal.
    const path=[a,...points,b];
    let d='M'+a.x+','+a.y;
    for(let i=1;i<path.length;i++){
      const p=path[i-1],q=path[i],before=path[i-2],after=path[i+1];
      const k=Math.min(45,Math.hypot(q.x-p.x,q.y-p.y)*0.36);
      const control=(x,y)=>{
        const s=Math.min(1/6,k/(Math.hypot(x,y)||1));
        return {x:x*s,y:y*s};
      };
      const u=before?control(q.x-before.x,q.y-before.y):{x:k,y:0};
      const v=after?control(after.x-p.x,after.y-p.y):{x:k,y:0};
      d+=' C'+(p.x+u.x)+','+(p.y+u.y)+' '+(q.x-v.x)+','+(q.y-v.y)+' '+q.x+','+q.y;
    }
    return d;
  }
  // When dragging a curved route, insert on the nearest segment in path order.
  function segmentAt(a,b,points,pos){
    if(!points.length)return 0;
    const svg=document.createElementNS('http://www.w3.org/2000/svg','path');
    const [origin,...parts]=linePath(a,b,points).split(' C');
    let start=origin,min=Infinity,at=0;
    parts.forEach((part,i)=>{
      svg.setAttribute('d',start+' C'+part);
      const length=svg.getTotalLength(),steps=Math.max(6,Math.ceil(length/8));
      for(let j=0;j<=steps;j++){
        const p=svg.getPointAtLength(length*j/steps),distance=Math.hypot(pos.x-p.x,pos.y-p.y);
        if(distance<min){min=distance;at=i;}
      }
      start='M'+part.split(' ').at(-1);
    });
    return at;
  }
  function drawWires(all){
    const controls=[],paths=[];
    if(run||!connection(wireKey))clearWire();
    for(const dest of all)for(const edge of dest.from){
      const src=node(edge.id);if(!src)continue;
      const pair=src.id+':'+dest.id,active=wireKey===pair;
      const [a,b]=ends(src,dest,edge),points=edge.points||[];
      const color=active?'#2457db':edge.when==='yes'?'#17866b':edge.when==='no'?'#b25c24':'#758fbf';
      const d=linePath(a,b,points);
      paths.push(`<path d="${d}" fill="none" stroke="${color}" stroke-width="${active?3:2}"/>
        <path d="M${b.x-7},${b.y-5} l10 5 -10 5Z" fill="${color}"/>`);
      if(run)continue;
      paths.push(`<path d="${d}" data-wire="${pair}" fill="none" stroke="transparent" stroke-width="16"/>`);
      let mid={x:(a.x+dest.x)/2,y:(a.y+b.y)/2};
      if(points.length){
        const marks=[a,...points,b],segments=linePath(a,b,points).split(' C').slice(1);
        let max=-1;
        segments.forEach((segment,i)=>{
          const p=marks[i],q=marks[i+1],length=Math.hypot(q.x-p.x,q.y-p.y);
          if(length<=max)return;
          max=length;
          const [u,v]=segment.split(' ').map(z=>z.split(',').map(Number));
          mid={x:(p.x+3*u[0]+3*v[0]+q.x)/8,y:(p.y+3*u[1]+3*v[1]+q.y)/8};
        });
      }
      controls.push(`<button type="button" data-st="insert" data-key="${pair}" class="stInsert"
        data-left="${mid.x}" data-top="${mid.y}" aria-label="${src.id} 到 ${dest.id} 调整连线或插入节点" title="调整连线、插入节点或断开">+</button>`);
      if(!active)continue;
      const handle=(name,p,label,symbol)=>controls.push(`<button type="button" class="stHandle" data-handle="${name}" data-st="handle" data-key="${name}"
        aria-pressed="${changing===name}" aria-label="${label}" title="${label}" data-left="${p.x}" data-top="${p.y}">${symbol}</button>`);
      const close=Math.abs(b.x-a.x)<82&&Math.abs(b.y-a.y)<40;
      handle('start',{x:a.x+19,y:a.y-(close?15:0)},'拖动或点选更换起点','');
      handle('end',{x:b.x-10,y:b.y+(close?15:0)},'拖动或点选更换终点','');
      points.forEach((p,i)=>handle(String(i),p,'拖动调整，点击删除控制点 '+(i+1),''));
    }
    return {paths:paths.join(''),controls:controls.join('')};
  }
  function graph(field=''){
    record(field);
    const all=draft.nodes,plane=el('Plane'),view=el('View');
    const points=routePoints();
    const w=Math.max(view.clientWidth/zoom+200,...points.map(p=>p.x+100),...all.map(n=>n.x+435));
    const h=Math.max(view.clientHeight/zoom+150,...points.map(p=>p.y+100),...all.map(n=>n.y+280));
    Object.assign(el('Size').style,{width:Math.floor(w*zoom)+'px',height:Math.floor(h*zoom)+'px'});
    Object.assign(plane.style,{width:w+'px',height:h+'px',transform:'scale('+zoom+')'});
    const {paths,controls}=drawWires(all);
    const active=selection();
    plane.innerHTML=`<svg class="stWires" width="${w}" height="${h}" aria-hidden="true">${paths}<path id="stGhost" fill="none" stroke="#3266de" stroke-dasharray="6 4" stroke-width="2"/></svg>`+controls+all.map(n=>{
      const state=run?.states[n.id],desc=run?statuses[state?.status]||'本次未运行':label(n)||n.target&&'需重新选择资源'||
        (n.type==='condition'?n.value:n.type==='file'?n.filename:n.type==='timer'?n.mode==='at'?times(+n.value):n.value+' 秒':
          n.type==='transform'?({trim:'移除首尾空白',json:'提取 '+(n.value||'JSON'),replace:'替换文字',template:'模板拼接'})[n.mode]:'');
      const ports=run?'':(n.type==='condition'?['yes','no']:['']).map(dir=>{
        const caption=dir==='yes'?'是':dir==='no'?'否':'+';
        return `<button type="button" class="stPort" data-port="${n.id}" data-branch="${dir}" data-st="connect" data-key="${n.id}:${dir}"
          aria-pressed="${link===n.id&&branch===dir}" aria-label="从 ${n.id} ${dir?caption+'分支':''}连接下游" title="点击或拖出连线"
          data-left="${n.x+182}" data-top="${exitY(n,dir)}">${caption}</button>`;
      }).join('');
      return `<button data-node="${n.id}" type="button" title="${esc(label(n)||n.name)}" aria-pressed="${active.has(n.id)}" data-state="${state?.status||''}">
        <span>${glyph(n.type)}${kinds[n.type][0]}<small>${n.id}</small></span><strong>${esc(n.name)}</strong>
        <small>${esc(desc||(n.from.length?n.from.map(e=>e.id).join(' + '):'流程输入'))}</small></button>${ports}`;
    }).join('')+(!all.length?`<div class="stEmpty"><b>添加第一个节点</b><p>点选节点或拖到画布上，也可以从模板开始。</p>${btn('market','浏览模板')}</div>`:'');
    for(const b of plane.querySelectorAll('[data-left]')){
      b.style.left=b.dataset.left+'px';b.style.top=b.dataset.top+'px';
    }
    for(const b of plane.querySelectorAll('[data-node]')){
      const n=node(b.dataset.node);b.style.left=n.x+'px';b.style.top=n.y+'px';
    }
    el('Help').textContent=changing?'选择新'+(changing==='start'?'起点':'终点')+' · Esc 取消':wireKey?'拖动端点改接 · 拖线调整 · 点控制点移除':link?'选择下游 · Esc 取消':Math.round(zoom*100)+'% · '+all.length+' 个节点 · '+
      (run?'点击查看变量':active.size>1||multiple?'已选 '+active.size+' 个':'拖动圆点连线');
    if(!run){
      el('Version').textContent=(draft.version?'v'+draft.version:'草稿')+(dirty?' · 未保存':'');
      const tool=k=>el('Edit').querySelector('[data-st="'+k+'"]');
      tool('undo').disabled=position<=0;tool('redo').disabled=position===edits.length-1;
      tool('multi').setAttribute('aria-pressed',String(multiple));
      tool('arrange').disabled=!all.length;
      tool('copyNodes').disabled=!active.size;
      const remove=tool('deleteNodes');
      remove.textContent=wireKey?'断开连线':'删除节点';
      remove.title=wireKey?'只断开当前连线，保留两端节点':active.size?'删除选中的 '+active.size+' 个节点及其连线':'先选中节点或连线';
      remove.disabled=!wireKey&&!active.size;
    }
  }
  function scale(factor,x,y){
    const v=el('View');
    x??=v.clientWidth/2;y??=v.clientHeight/2;
    const before=zoom,px=(v.scrollLeft+x)/before,py=(v.scrollTop+y)/before;
    zoom=Math.min(1.8,Math.max(0.12,factor));graph();
    v.scrollTo(px*zoom-x,py*zoom-y);
  }
  function fit(editing=false){
    const v=el('View'),all=draft.nodes;
    const points=routePoints();
    const width=Math.max(...points.map(p=>p.x+20),...all.map(n=>n.x+208),1),
      height=Math.max(...points.map(p=>p.y+20),...all.map(n=>n.y+112),1);
    zoom=Math.min(1,Math.max(narrow()&&editing?0.88:0.06,Math.min(v.clientWidth/width,v.clientHeight/height)));
    graph();v.scrollTo(0,0);
    if(narrow()&&editing)reveal(current());
  }
  const opt=(value,name,on)=>`<option value="${esc(value)}"${on?' selected':''}>${esc(name)}</option>`;
  const field=(n,k,name,options,empty)=>`<label>${name}<select data-field="${k}">${empty?option('',empty):''}
    ${options.map(x=>opt(x.id,x.label,n[k]===x.id&&(k!=='target'||n.guard===x.guard))).join('')}</select></label>`;
  const textField=(n,k,name,len=120)=>`<label>${name}<input type="text" data-field="${k}" value="${esc(n[k]||'')}" maxlength="${len}"></label>`;
  const modes=(n,rows)=>field(n,'mode','操作',Object.entries(rows).map(([id,label])=>({id,label})));
  const block=(title,s)=>`<h4>${title}</h4><pre>${esc(s||'（空）')}</pre>`;
  // Filters are local to a node and never become part of a version or request.
  const targetFilters=new WeakMap();
  const isStudioTarget=n=>n.type==='agent'||n.type==='browser';
  const displayId=(name,id)=>name&&name!==id?name+'（'+id+'）':id;
  const targetDevice=x=>displayId(x.deviceName,x.pin);
  function studioTargetSummary(n){
    if(!n.target||run?.redacted)return '';
    const x=selectedResource(n);
    if(!x)return `<p class="stWarn">${esc(n.target)} · ${run?'原设备或授权已变化。':'目标已变化，请重新选择。'}</p>`;
    return `<dl class="stDestination">
      <dt>设备</dt><dd>${esc(targetDevice(x))}</dd>
      <dt>智能体</dt><dd>${esc(displayId(x.agentName,x.agent))}</dd>
      ${x.skill?`<dt>技能</dt><dd>${esc(x.skill)}</dd>`:''}
      ${run?'':`<dt>状态</dt><dd class="${x.ready?'stTargetReady':'stTargetWait'}">${esc(x.state)}${x.ready?'':'，暂不能接单'}</dd>`}
    </dl>`;
  }
  function studioTargetOptions(n){
    const {pin,q}=targetFilters.get(n),words=q.trim().toLowerCase().split(/\s+/);
    const all=choices[n.type],picked=selectedResource(n);
    const matches=all.filter(x=>(!pin||pin===x.pin)&&words.every(w=>x.label.toLowerCase().includes(w)));
    const outside=picked&&!matches.includes(picked);
    const row=x=>opt(x.id,[x.pin+'/'+x.agent,x.agentName!==x.agent&&x.agentName,x.skill,x.state].filter(Boolean).join(' · '),x===picked);
    const groups=new Map();
    for(const x of matches){
      if(!groups.has(x.pin))groups.set(x.pin,[]);
      groups.get(x.pin).push(x);
    }
    const placeholder=opt('',picked?'取消当前选择':matches.length?'请选择目标':'暂无匹配目标',!picked);
    const options=[...groups.values()].map(rows=>`<optgroup label="${esc(targetDevice(rows[0]))}">${rows.map(row).join('')}</optgroup>`).join('');
    const kept=outside?`<optgroup label="已选目标 · 不在筛选内">${row(picked)}</optgroup>`:'';
    return {html:placeholder+options+kept,
      note:all.length?'匹配 '+matches.length+' 项'+(outside?'，原目标仍保留':''):
        n.type==='browser'?'暂无获准的浏览器技能，请核对技能与工具回执支持。':'暂无已授权的智能体，请核对设备接入与接单范围。'};
  }
  function studioTargetPicker(n){
    const devices=new Map(choices[n.type].map(x=>[x.pin,targetDevice(x)]));
    if(!targetFilters.has(n))targetFilters.set(n,{pin:'',q:''});
    const filters=targetFilters.get(n);
    if(!devices.has(filters.pin))filters.pin='';
    const {html,note}=studioTargetOptions(n);
    return `<fieldset class="stTargetPicker">
      <legend>${n.type==='browser'?'浏览器执行目标':'智能体执行目标'}</legend>
      <label>设备筛选<select id="stTargetDevice">${opt('','全部设备 · '+devices.size,!filters.pin)}
        ${[...devices].map(([id,name])=>opt(id,name,id===filters.pin)).join('')}</select></label>
      <input id="stTargetQuery" type="search" aria-label="搜索执行目标" placeholder="搜设备、智能体、ID 或技能" autocomplete="off" maxlength="100" value="${esc(filters.q)}">
      <div class="stTargetActions"><small id="stTargetCount" role="status">${esc(note)}</small>${btn('refreshTargets','刷新名单')}</div>
      <label>${n.type==='browser'?'智能体与技能':'接收智能体'}<select data-field="target">${html}</select></label>
      ${studioTargetSummary(n)}
    </fieldset>`;
  }
  function filterStudioTargets(n){
    targetFilters.set(n,{pin:el('TargetDevice').value,q:el('TargetQuery').value});
    const {html,note}=studioTargetOptions(n);
    el('Props').querySelector('[data-field="target"]').innerHTML=html;
    el('TargetCount').textContent=note;
  }
  async function refreshStudioTargets(){
    const n=current();
    if(run||!n||!isStudioTarget(n))return;
    const fresh=await call('list');
    if(run||current()!==n)return;
    choices.agent=fresh.choices.agent;
    choices.browser=fresh.choices.browser;
    graph();props();
    el('TargetCount').textContent='已刷新 · '+el('TargetCount').textContent;
  }
  // Draft-only preferences must not be sent as dormant configuration.
  const modesByNode=new WeakMap(),units=new WeakMap();
  const durations={s:1,m:60,h:3600,d:86400};
  const numericModes=new Set(['above','below','atLeast','atMost']);
  const templateLabels={agent:'任务指令',browser:'浏览器任务指令',model:'用户消息',knowledge:'检索问题',
    approval:'审批时展示的内容',notify:'站内通知正文',http:'发送的 input 内容',loop:'逐行输入',subflow:'传给子流程的输入',
    file:'保存的文件内容',parallel:'分发内容',join:'汇合结果模板',condition:'判断内容',transform:'处理前的输入',timer:'等待后传递的内容'};
  function setMode(n,mode){
    if(mode===n.mode)return;
    const memory=modesByNode.get(n)||new Map();
    modesByNode.set(n,memory);
    const keys=n.type==='file'?['target','guard','space','folder','filename','template']:['value','replacement'];
    const prior={};
    for(const k of keys)if(Object.hasOwn(n,k)){prior[k]=n[k];delete n[k];}
    memory.set(n.mode,prior);
    n.mode=mode;
    if(memory.has(mode))Object.assign(n,memory.get(mode));
    else if(n.type==='timer'&&mode==='delay')n.value='60';
    else if(n.type==='file'&&mode!=='save'&&prior.target)Object.assign(n,{target:prior.target,guard:prior.guard});
    else if(n.type==='condition'&&mode!=='missing'&&prior.value!==undefined&&
      (!numericModes.has(mode)||Number.isFinite(Number(prior.value))))n.value=prior.value;
  }
  const rangeField=(n,key,name,start,end,initial)=>`<label>${name}<select data-field="${key}">${
    Array.from({length:end-start+1},(_,i)=>opt(String(start+i),String(start+i),(n[key]??initial)===start+i)).join('')
  }</select></label>`;
  // HTML consumes the first newline after a textarea's opening tag. Supply
  // that newline ourselves so a literal leading newline stays editable.
  const memo=(n,k,name,limit=512,rows=2)=>`<label>${name}<textarea rows="${rows}" maxlength="${limit}" data-field="${k}">\n${esc(n[k]??'')}</textarea></label>`;
  const showSeparator=value=>(value??'\n\n').replaceAll('\\','\\\\').replaceAll('\n','\\n').replaceAll('\t','\\t').replaceAll('\r','\\r');
  const readSeparator=value=>value.replace(/\\([\\nrt])/g,(_,k)=>({n:'\n',t:'\t',r:'\r','\\':'\\'})[k]);
  function separator(n){
    return textField({separator:showSeparator(n.separator)},'separator',n.type==='join'?'上游结果分隔符':'各行结果分隔符',160)+
      '<small>用 \\n 换行，\\t 制表。留空直接拼接，最多 80 个字符。</small>';
  }
  const resourceNames={knowledge:'检索知识库',model:'渠道与模型',http:'业务接口',loop:'每行执行的流程',subflow:'子流程版本',file:'来源文件 · 固定版本'};
  const resourceHints={knowledge:'请先在知识库中创建或取得可读权限。',model:'请先在模型中心配置并启用含可用模型的渠道。',
    http:'请在调度端设置 CLAWPOOL_STUDIO_ENDPOINTS。',file:'请先在文件管理中上传可读文件。',
    loop:'请先保存一个不含循环或子流程的画布版本。',subflow:'请先保存一个不含循环或子流程的画布版本。'};
  const needsTarget=n=>!!choices[n.type]&&!(n.type==='file'&&n.mode==='save');
  const resourceLabel=n=>isStudioTarget(n)?'执行目标':resourceNames[n.type];
  const adminOnly=n=>['model','http'].includes(n.type)&&!isAdmin();
  function resourceFields(n){
    const items=choices[n.type],target=selectedResource(n);
    let out='';
    if(needsTarget(n)){
      const pinned=n.type==='file'&&n.target&&n.guard&&!target;
      const options=pinned?[{id:n.target,label:'原固定版本 · '+n.target.slice(-6)+'（待核对）',guard:n.guard},...items]:items;
      out=field(n,'target',resourceNames[n.type],options,options.length?'请选择':'暂无可用选项');
      if(!options.length)out+=`<small>${adminOnly(n)?'只有管理员可直接调用此资源。':resourceHints[n.type]}</small>`;
      if(n.target&&!target)out+=`<p class="stWarn">${n.type==='file'?'当前列表未包含原固定版本，检查时将复核该版本。':'原资源或授权已变更，请重新选择。'}</p>`;
      if(target&&n.type==='file')out+=`<small>${esc(target.label)}${Number.isFinite(target.size)?' · '+(target.size/1024).toFixed(1)+' KiB':''}</small>`;
    }
    if(n.type==='file'&&n.mode!=='read'){
      const folders=choices.folders.filter(x=>x.space===n.space);
      const invalid=n.folder&&!folders.some(x=>x.id===n.folder);
      out+=field(n,'space','保存空间',choices.spaces,'请选择空间')+
        field(n,'folder','目标文件夹',invalid?[{id:n.folder,label:'原目录待核对'},...folders]:folders,'空间根目录')+
        (invalid?'<small>原目录未在列表中，保存前请核对。</small>':'')+
        textField(n,'filename','文件名',160)+'<small>用 {{run}} 插入运行编号，不会覆盖同名文件。</small>';
    }
    return out+`<div class="stResourceActions">${btn('refreshResources','刷新资源')}<small id="stResourcesNote" role="status"></small></div>`;
  }
  async function refreshResources(){
    const n=current();
    if(run||!n||!resourceNames[n.type])return;
    const fresh=await call('list');
    if(run||current()!==n)return;
    choices=fresh.choices;graph();props();
    el('ResourcesNote').textContent='资源已更新';
  }
  function timerFields(n){
    const mode=modes(n,{delay:'延迟执行',at:'指定时刻'});
    if(n.mode==='at'){
      const d=new Date(Number(n.value));
      const local=n.value&&Number.isFinite(+d)?new Date(+d-d.getTimezoneOffset()*60000).toISOString().slice(0,19):'';
      return mode+`<label>本地时间<input type="datetime-local" step="1" data-field="at" value="${local}"></label>
        <small>按 ${esc(Intl.DateTimeFormat().resolvedOptions().timeZone)} 输入，保存为固定时刻。</small>`;
    }
    const unit=units.get(n)||'s',value=n.value?Number(n.value)/durations[unit]:'';
    return mode+`<div class="stDelay"><label>等待时长<input type="number" min="0" step="any" data-field="value" value="${value}"></label>
      <label>单位<select data-unit>${Object.entries({s:'秒',m:'分钟',h:'小时',d:'天'}).map(([k,name])=>opt(k,name,k===unit)).join('')}</select></label></div>
      <small>切换单位会换算时长。最短 1 秒，最长 30 天，须能换算为整秒。</small>`;
  }
  function config(n){
    if(isStudioTarget(n))return studioTargetPicker(n)+`<div class="stSchedule">
      ${rangeField(n,'priority','优先级',0,9,0)}
      <label>超时（秒）<input type="number" min="30" max="3600" step="1" data-field="timeoutSec" value="${n.timeoutSec??300}"></label></div>
      <small>优先级越高越先派单。执行超时 30–3600 秒，默认 300 秒。</small>`;
    let extra='';
    if(n.type==='condition')extra=modes(n,{contains:'包含文字',notContains:'不包含文字',equals:'完全等于',startsWith:'开头是',endsWith:'结尾是',above:'数值大于',below:'数值小于',atLeast:'大于等于',atMost:'小于等于',missing:'内容为空'})+
      (n.mode==='missing'?'':numericModes.has(n.mode)?textField(n,'value','比较数值',512):memo(n,'value','匹配文字'));
    if(n.type==='transform')extra=modes(n,{template:'模板拼接',trim:'移除首尾空白',replace:'查找替换',json:'提取 JSON 字段'})+
      (n.mode==='replace'?memo(n,'value','查找文字')+memo(n,'replacement','替换为（留空即删除）'):
       n.mode==='json'?textField(n,'value','字段路径',512)+'<small>例如 items.0.title 表示第一项的 title。数组从 0 开始。</small>':'');
    if(n.type==='timer')extra=timerFields(n);
    if(n.type==='file')extra=modes(n,{read:'读取文本',copy:'跨目录复制',save:'保存文本'});
    if(resourceNames[n.type])extra+=resourceFields(n);
    if(n.type==='knowledge')extra+=rangeField(n,'topK','最多返回条数',1,5,5);
    if(n.type==='model')extra+=memo(n,'system','系统指令（可选）',4000,3)+'<small>固定指令，最多 4000 字。不展开变量，请勿填写密钥。</small>';
    if(n.type==='loop')extra+=rangeField(n,'limit','最多处理行数',1,10,10);
    if(n.type==='loop'||n.type==='join')extra+=separator(n);
    return extra;
  }
  function report(n){
    const s=run.states[n.id];
    const summary=isStudioTarget(n)?studioTargetSummary(n):'';
    if(!s)return summary+'<p>单节点调试未运行此节点。</p>';
    const retry=s.status==='failed'&&['active','failed'].includes(run.status);
    return `${summary}<b class="stStatus">${statuses[s.status]}${s.branch?' · '+(s.branch==='yes'?'是':'否'):''}</b>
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
        ${retry?(s.children?'<small>请先查看各项子流程结果。汇总失败时请修正流程后另行运行。</small>':
          s.history?.length>=10?'<small>已达 10 次重试上限，请核查并修正流程。</small>':btn('retry','核查后重试')):''}
        ${s.approved?`<small>已由 ${esc(s.approved)} 通过</small>`:''}`}`;
  }
  function outlets(n){
    if(!['condition','parallel'].includes(n.type))return '';
    const targets=draft.nodes.filter(t=>t.from.some(e=>e.id===n.id));
    const rows=targets.map(t=>{
      const edge=t.from.find(e=>e.id===n.id);
      const select=n.type==='condition'?`<select aria-label="${t.id} 的分支" data-outlet="${t.id}">${opt('yes','是',edge.when==='yes')}${opt('no','否',edge.when==='no')}</select>`:'';
      return `<div><span>${t.id} · ${esc(t.name)}</span>${select}${btn('select','查看',t.id)}</div>`;
    });
    return `<h4>${n.type==='condition'?'条件出口':'并行下游'} · ${rows.length}</h4><section>${rows.join('')||'<small>暂无下游，拖出连线或选择下方的「连接下游」。</small>'}</section>`;
  }
  function props(){
    const n=current(),p=el('Props');
    const inspect=wireKey||selected;
    if(p.dataset.inspect!==inspect){p.dataset.inspect=inspect;p.scrollTop=0;}
    if(!run&&wireKey){
      const {src,dest,edge}=connection(wireKey);
      const via=edge.when==='yes'?' · 是':edge.when==='no'?' · 否':'';
      p.innerHTML=`<header>${glyph('parallel')}<b>已选连线</b><small>${src.id} → ${dest.id}</small></header>
        <section class="stEnds"><small>起点${via}</small>${btn('select',src.name+' · '+src.id,src.id)}
          <small>终点</small>${btn('select',dest.name+' · '+dest.id,dest.id)}</section>
        <small>拖圆点改接起点或终点。拖动线身可以绕开卡片。</small>
        ${btn('disconnectWire','断开连线',wireKey)}<small>保留两端节点和配置。断开后请核对下游的输入来源。</small>`;
      p.scrollTop=0;
      return;
    }
    if(!n){p.innerHTML='<h3>画布设置</h3><p>点节点编辑配置，点连线调整或断开。按住 Shift 可选择多个节点。</p>';return;}
    if(!run&&chosen.size>1){
      p.innerHTML=`<h3>已选 ${chosen.size} 个节点</h3><p>拖动选中的任意卡片一起移动。复制会保留组内连线和组外的输入来源。</p>
        <section>${draft.nodes.filter(x=>chosen.has(x.id)).map(x=>`<div>${glyph(x.type)}<span>${esc(x.name)} · ${x.id}</span></div>`).join('')}</section>${btn('clearGroup','退出多选')}`;
      return;
    }
    const sources=draft.nodes.filter(x=>x!==n&&!n.from.some(e=>e.id===x.id));
    p.innerHTML=`<header>${glyph(n.type)}<b>${kinds[n.type][0]}</b><small>${n.id}</small></header>
      ${run?`<h3>${esc(n.name)}</h3>${report(n)}`:`
      ${textField(n,'name','节点名称',72)}${config(n)}<small>${tips[n.type]}</small>
      ${outlets(n)}
      <h4>上游连线</h4>${n.from.length>1?'<small>上下顺序决定 {{data}} 的拼接顺序。</small>':''}<section>${n.from.map((e,index)=>{
        const src=node(e.id);
        return `<div><span>${e.id} · ${esc(src.name)}</span>${src.type==='condition'?`<select aria-label="条件分支" data-when="${e.id}">${opt('yes','是',e.when==='yes')}${opt('no','否',e.when==='no')}</select>`:''}${n.from.length>1?`<div class="stOrder">${index?btn('sourceUp','上移',e.id):''}${index+1<n.from.length?btn('sourceDown','下移',e.id):''}</div>`:''}${btn('unlink','断开',e.id)}</div>`;
      }).join('')||'<small>接收流程输入</small>'}</section>
      ${sources.length?`<select id="stSource" aria-label="添加上游"><option value="">＋ 添加上游</option>${sources.map(x=>option(x.id,x.id+' · '+x.name)).join('')}</select>`:''}
      ${n.type==='file'&&n.mode!=='save'?'':`<label>${templateLabels[n.type]||'输入模板'}<textarea rows="3" maxlength="4000" data-field="template" placeholder="留空沿用输入">\n${esc(n.template||'')}</textarea></label>
      <small>{{input}} 原始输入　{{data}} 上游结果</small>
      <div>${['input','data',...n.from.map(e=>e.id)].map(k=>btn('var','{{'+k+'}}'+(node(k)?' · '+node(k).name:''),k)).join('')}</div>`}
      <div>${btn('link',link?'取消连线':'连接下游')}${btn('single','调试此节点')}</div>`}`;
  }
  async function inspectGraph(){
    const issues=[],seen=new Set();
    const issue=(n,message,warning=false)=>{
      const key=(n?.id||'')+'/'+message;
      if(!seen.has(key))issues.push({n,message,warning});
      seen.add(key);
    };
    if(!draft.name.trim()||/[\p{Cc}\p{Cf}]/u.test(draft.name))issue(null,'请填写有效的画布名称');
    if(!draft.nodes.length)issue(null,'请先添加节点');
    for(const n of draft.nodes){
      const problem=message=>issue(n,message),advice=message=>issue(n,message,true);
      const outgoing=draft.nodes.flatMap(v=>v.from.filter(e=>e.id===n.id));
      if(!n.name.trim()||/[\p{Cc}\p{Cf}]/u.test(n.name))problem('填写有效的节点名称');
      const target=selectedResource(n);
      if(needsTarget(n)&&!target&&!(n.type==='file'&&n.target&&n.guard)){
        problem(adminOnly(n)?'此节点需管理员配置':(n.target?'原资源或授权已变更，请重新选择':'请选择')+resourceLabel(n));
      }
      if(isStudioTarget(n)){
        if(target&&!target.ready)advice('当前目标暂不能接单，确认是否等待');
        if(n.timeoutSec!==undefined&&(!Number.isInteger(n.timeoutSec)||n.timeoutSec<30||n.timeoutSec>3600))
          problem('超时须为 30 至 3600 秒的整数');
      }
      if(n.type==='condition'){
        if(n.mode!=='missing'&&!n.value?.trim())problem('补充匹配条件');
        else if(numericModes.has(n.mode)&&!Number.isFinite(Number(n.value)))problem('比较值必须为有效数字');
        if(!['yes','no'].every(k=>outgoing.some(e=>e.when===k)))advice('有条件出口未接线，核对是否应在此结束');
      }
      if(n.type==='join'&&n.from.length<2)problem('汇合需要至少两个上游');
      if(n.type==='parallel'&&outgoing.length<2)problem('并行分发需要至少两个下游');
      if(n.separator?.length>80)problem('结果分隔符最多 80 字');
      if(n.type==='transform'){
        if(n.mode==='json'&&!n.value?.split('.').every(k=>k.trim()&&!/[\[\]\p{Cc}]/u.test(k)))
          problem('填写有效的字段路径，例如 items.0.title');
        if(n.mode==='replace'&&!n.value)problem('填写查找文字');
      }
      if(n.type==='timer'){
        if(!/^\d{1,13}$/.test(n.value||'')||+n.value<=0||n.mode==='delay'&&+n.value>2592000)
          problem(n.mode==='at'?'请指定有效时刻':'等待时间须为 1 秒至 30 天内的整秒数');
        else if(n.mode==='at'&&+n.value<=Date.now())advice('指定时刻已过，运行到此节点时将立即继续');
      }
      if(n.type==='file'){
        if(n.mode==='read'&&target?.size>65536)problem('文本读取限 64 KiB，传输文件请选复制');
        if(n.mode!=='read'){
          if(!choices.spaces.some(x=>x.id===n.space))problem('请选择有写入权限的目标空间');
          const name=n.filename||'';
          if(!name.trim()||name!==name.trim()||['.','..'].includes(name)||/[\\\/:\p{Cc}\p{Cf}\p{Zp}\p{Zl}]/u.test(name))problem('请检查目标文件名、首尾空格和非法字符');
          else if(name.replaceAll('{{run}}','x'.repeat(36)).length>160)problem('插入运行号后文件名超过 160 字');
        }
      }
      const left=(n.template||'').replace(/\{\{\s*([^{}]*?)\s*\}\}/g,(_,id)=>{
        if(!['input','data'].includes(id)&&!n.from.some(e=>e.id===id))problem('模板中的 {{'+id+'}} 缺少直接上游');
        return '';
      });
      if(/[{}]{2}/.test(left))problem('检查模板中的变量括号');
    }
    let verified=false;
    if(!issues.some(x=>!x.warning)){
      try{
        verified=(await call('check',{name:draft.name,nodes:draft.nodes})).ok===true;
        if(!verified)issue(null,'调度端未确认检查结果，请核对版本');
      }catch(error){
        if(!here())return;
        const message=error.message||'调度端检查失败，请稍后重试';
        const named=draft.nodes.filter(n=>message.includes('「'+n.name+'」'));
        if(named.length)for(const n of named)issue(n,message);
        else issue(null,message);
      }
    }
    const failed=issues.filter(x=>!x.warning).length;
    modal('检查画布',`<p>${verified?'调度端已核对参数、连线、资源版本及权限。':'有 '+failed+' 项需要修正，请处理后再次检查。'}
      ${issues.length>failed?'另有 '+(issues.length-failed)+' 项运行提示。':''}不会保存、派单或调用外部服务。设备状态与运行数据需在执行时再次核对。</p>
      <section>${issues.map(({n,message,warning})=>`<div><span>${warning?'提示 · ':''}${n?n.id+' · '+esc(n.name):'画布'}<small>${esc(message)}</small></span>${n?btn('locate','定位',n.id):''}</div>`).join('')}</section>`);
  }
  function picker(spec){
    if(run||draft.nodes.length>=32&&!spec.to)throw Error('最多 32 个节点');
    insertion=spec;
    const src=node(spec.from),dest=node(spec.to);
    modal(dest?'在连线中插入节点':src?'添加下游节点':'添加独立节点',`
      <p>${src?esc(src.name)+(dest?' → '+esc(dest.name)+'。下游对该来源的变量引用将改为新节点。':' · 新节点将接收它的输出。'):'从流程输入开始一条新路径。'}</p>
      <div class="stChooser">${categories.flatMap(([,types])=>types).map(type=>
        `<button type="button" data-st="choose" data-key="${type}" ${draft.nodes.length>=32?'disabled':''}>${glyph(type)}${kinds[type][0]}</button>`).join('')}</div>
      ${dest?`<div class="stAdjust">${btn('changeStart','改接起点')}${btn('changeEnd','改接终点')}${btn('straighten','恢复自动布线')}${btn('disconnect','断开这条连线')}</div>`:''}`);
  }
  function usedIds(){
    // A dangling reference after deletion must never silently bind to a new node.
    const taken=new Set(draft.nodes.map(n=>n.id));
    for(const n of draft.nodes)for(const field of inputTemplates(n))
      for(const ref of field.template.matchAll(/\{\{\s*(n\d+)\s*\}\}/g))taken.add(ref[1]);
    return taken;
  }
  function reserveId(taken){
    let i=1;while(taken.has('n'+i))i++;
    const id='n'+i;taken.add(id);return id;
  }
  function freePlace(x,y){
    const clear=(a,b)=>!draft.nodes.some(n=>Math.abs(n.x-a)<202&&Math.abs(n.y-b)<108);
    x=clamp(x);y=clamp(y);
    if(clear(x,y))return {x,y};
    for(let dist=1;dist<=36;dist++){
      for(const dx of [0,1,-1])for(const dy of [1,-1]){
        const a=clamp(x+dx*235),b=clamp(y+dy*dist*124);
        if(clear(a,b))return {x:a,y:b};
      }
    }
    for(let a=24;a<4000;a+=235)for(let b=24;b<4000;b+=124)if(clear(a,b))return {x:a,y:b};
    throw Error('请先整理画布');
  }
  const reference=(value,remap)=>value?.replace(/\{\{\s*(n\d+)\s*\}\}/g,(s,k)=>remap.has(k)?'{{'+remap.get(k)+'}}':s);
  // Rewiring must include the file node's temporarily hidden save template,
  // without ever putting its inactive settings into the submitted graph.
  function inputTemplates(n){
    return [n,n.type==='file'&&n.mode!=='save'&&modesByNode.get(n)?.get('save')].filter(x=>x?.template);
  }
  function remapInputs(n,mapping){
    const values=inputTemplates(n).map(field=>[field,reference(field.template,mapping)]);
    if(values.some(([,text])=>text.length>4000))throw Error('修改后输入模板超过 4000 字，请先缩短模板');
    for(const [field,text] of values)field.template=text;
  }
  function add(type,x,y,spec){
    if(run||!Object.hasOwn(kinds,type))return;
    if(draft.nodes.length>=32)throw Error('最多 32 个节点');
    const src=spec?node(spec.from):node(link)||current(),dest=node(spec?.to);
    const edge=dest?.from.find(e=>e.id===src?.id);
    if(dest&&!edge)throw Error('原连线已改变，请重新选择');
    const id=reserveId(usedIds());
    const from=edge?[{...edge}]:src?[{id:src.id,...(src.type==='condition'?{when:spec?.when||branch||nextBranch(src.id)}:{})}]:[];
    const opts=({file:{mode:'read'},timer:{mode:'delay',value:'60'},condition:{mode:'contains'},transform:{mode:'template'}})[type];
    const pos=freePlace(x??(src?.x??-224)+252,y??src?.y??130);
    const n={id,type,name:kinds[type][0],from,...pos,...opts};
    if(edge){
      const index=dest.from.indexOf(edge);
      remapInputs(dest,new Map([[src.id,id]]));
      dest.from[index]={id,...(type==='condition'?{when:'yes'}:{})};
    }
    clearSelection();draft.nodes.push(n);dirty=true;
    if(edge){selected=id;arrange();}
    else focusNode(id);
  }
  function arrange(){
    if(run||!draft.nodes.length)return;
    const layers=[],depth=new Map();
    for(let i=0;depth.size<draft.nodes.length;i++){
      const row=draft.nodes.filter(n=>!depth.has(n.id)&&n.from.every(e=>depth.has(e.id))).sort((a,b)=>a.y-b.y||a.x-b.x);
      if(!row.length)throw Error('连线存在循环或缺少上游');
      layers.push(row);
      row.forEach(n=>depth.set(n.id,i));
    }
    // Use a serpentine second row for long chains within the saved coordinate range.
    const width=16,rows=[layers.slice(0,width),layers.slice(width)].filter(r=>r.length);
    let top=30;
    rows.forEach((batch,index)=>{
      const height=Math.max(...batch.map(r=>r.length));
      batch.forEach((row,i)=>row.forEach((n,j)=>{
        n.x=28+(index?width-1-i:i)*254;
        n.y=top+Math.round((j+(height-row.length)/2)*124);
      }));
      top+=height*124+56;
    });
    link='';branch='';dirty=true;fit();props();
  }
  function duplicate(){
    const group=selection(),items=draft.nodes.filter(n=>group.has(n.id));
    if(!items.length)return;
    if(draft.nodes.length+items.length>32)throw Error('复制后将超过 32 个节点，请减少选择');
    const taken=usedIds(),mapping=new Map(items.map(n=>[n.id,reserveId(taken)]));
    const copies=structuredClone(items);
    for(const n of copies)remapInputs(n,mapping);
    for(const n of copies){
      n.id=mapping.get(n.id);n.name=Array.from(n.name).slice(0,34).join('')+' 副本';
      const placed=freePlace(n.x+24,n.y+125);
      for(const edge of n.from)if(mapping.has(edge.id)){
        edge.id=mapping.get(edge.id);
        for(const p of edge.points||[]){
          p.x=limitPoint(p.x+placed.x-n.x);p.y=limitPoint(p.y+placed.y-n.y);
        }
      }
      Object.assign(n,placed);draft.nodes.push(n);
    }
    chosen.clear();for(const n of copies)chosen.add(n.id);
    multiple=copies.length>1;selected=copies[0].id;link='';branch='';dirty=true;
    graph();props();reveal(current());
  }
  function removeNodes(ids){
    if(run||wireKey||!ids.length)return;
    const remove=new Set(ids);
    draft.nodes=draft.nodes.filter(n=>!remove.has(n.id));
    for(const n of draft.nodes)n.from=n.from.filter(e=>!remove.has(e.id));
    clearSelection();dirty=true;graph();props();
  }
  const nextBranch=id=>draft.nodes.some(n=>n.from.some(e=>e.id===id&&e.when==='yes'))?'no':'yes';
  function selectWire(pair){
    if(!connection(pair))return;
    clearSelection();wireKey=pair;
    graph();props();view.focus({preventScroll:true});
  }
  // All ways to disconnect an edge share this path. Never fall back to node deletion.
  function disconnect(pair){
    const spec=connection(pair);
    if(run||!spec)return;
    const {src,dest,edge}=spec;
    dest.from.splice(dest.from.indexOf(edge),1);
    clearSelection();graph();props();
    const referenced=dest.template&&reference(dest.template,new Map([[src.id,'data']]))!==dest.template;
    const note=referenced?'终点模板仍引用 '+src.id+'，请在运行前修改或重新连线。':
      dest.from.length?'终点将从其余上游接收输入。':'终点已无上游，将直接接收流程输入。';
    el('Props').innerHTML=`<h3 role="status">已断开 ${src.id} → ${dest.id}</h3>
      <p>两端节点和配置均已保留。${note}</p>
      ${btn('select','查看终点 · '+dest.name,dest.id)}<small>可用工具栏的「撤销」恢复连线。</small>`;
    el('Props').scrollTop=0;
  }
  function validateEdge(src,dest,ignore){
    if(!src||!dest||dest===src)throw Error('请连接两个不同的节点');
    if(dest.from.some(e=>e!==ignore&&e.id===src.id))throw Error('两个节点已连接，不能重复连线');
    if(dest.from.filter(e=>e!==ignore).length>=16)throw Error('每个节点最多连接 16 个上游');
    const stack=[src],seen=new Set();
    while(stack.length){
      const n=stack.pop();
      if(n===dest)throw Error('不能创建循环连线，请使用循环节点');
      if(seen.has(n))continue;
      seen.add(n);
      for(const e of n.from)if(e!==ignore)stack.push(node(e.id));
    }
  }
  function reconnect(pair,handle,id,when){
    const previous=connection(pair);if(!previous||run)return;
    const {src,dest,edge}=previous;
    const from=handle==='start'?node(id):src,to=handle==='end'?node(id):dest;
    validateEdge(from,to,edge);
    err();
    const replaced={...edge,id:from.id};
    if(from.type==='condition'){
      if(!when&&!edge.when)throw Error('请选择条件节点的「是」或「否」出口');
      replaced.when=when||edge.when;
    }else delete replaced.when;
    if(dest===to){
      remapInputs(dest,new Map([[src.id,from.id]]));
      dest.from[dest.from.indexOf(edge)]=replaced;
    }else{
      dest.from.splice(dest.from.indexOf(edge),1);
      to.from.push(replaced);
      if(dest.template&&reference(dest.template,new Map([[src.id,'data']]))!==dest.template)
        err(Error('原终点 '+dest.id+' 的模板仍引用 '+src.id+'，请用「检查」定位并修改后再运行。'));
    }
    selectWire(from.id+':'+to.id);
  }
  function adjustHandle(handle){
    const spec=connection(wireKey);if(!spec||run)return;
    if(handle==='start'||handle==='end')changing=handle===changing?'':handle;
    else{
      spec.edge.points.splice(Number(handle),1);
      if(!spec.edge.points.length)delete spec.edge.points;
      changing='';
    }
    graph();view.focus({preventScroll:true});
  }
  function moveWire(d,e){
    const {edge,src,dest}=connection(d.pair),[a,b]=ends(src,dest,edge),p=point(e);
    const points=structuredClone(edge.points||[]);
    if(d.handle==='start')Object.assign(a,p);
    else if(d.handle==='end')Object.assign(b,p);
    else{
      if(d.handle===undefined){
        if(points.length>=8){d.full=true;return;}
        d.at??=segmentAt(a,b,points,d.origin);
        points.splice(d.at,0,{});
      }
      const pos={x:limitPoint(p.x),y:limitPoint(p.y)};
      points[d.at??Number(d.handle)]=pos;d.points=points;
    }
    el('Ghost').setAttribute('d',linePath(a,b,points));
  }
  function finishWire(d,e,cancel){
    el('Ghost').removeAttribute('d');
    if(cancel)return;
    if(!d.moved){if(!d.insert&&d.handle===undefined)selectWire(d.pair);return;}
    const spec=connection(d.pair);if(!spec)return;
    const target=document.elementFromPoint(e.clientX,e.clientY);
    if(!target||!view.contains(target))return;
    if(d.full){err(Error('每条连线最多 8 个控制点，点选已有控制点可移除。'));return;}
    if(d.handle==='start'||d.handle==='end'){
      const card=target.closest('[data-node],[data-port]');
      if(!card){err(Error('请将端点拖到节点或连接口，原连线已保留。'));return;}
      try{reconnect(d.pair,d.handle,card.dataset.node||card.dataset.port,d.handle==='start'?card.dataset.branch:'');}
      catch(ex){err(ex);}
    }else if(d.points){
      if(target.closest('[data-node],[data-port]')){err(Error('请把控制点放在卡片外，方便再次调整。'));return;}
      err();spec.edge.points=d.points;
      selectWire(d.pair);
    }
  }
  function wire(from,to,when=branch){
    const src=node(from),dest=node(to);link='';branch='';clearWire();
    try{validateEdge(src,dest);}catch(error){graph();props();throw error;}
    dest.from.push({id:from,...(src.type==='condition'?{when:when||nextBranch(from)}:{})});
    dirty=true;focusNode(to);
  }
  function reveal(n){
    const v=el('View');
    if(n)v.scrollTo(Math.max(0,(n.x+91)*zoom-v.clientWidth/2),Math.max(0,(n.y+45)*zoom-v.clientHeight/2));
  }
  function focusNode(id){
    clearWire();selected=id;chosen.clear();
    if(run)draw();else{graph();props();}
    reveal(node(id));
    if(narrow())el('Props').scrollIntoView({block:'nearest'});
  }
  function input(e){
    const t=e.target,k=t.dataset.field,n=current();
    if(run||!here()||busy)return;
    if(t.id==='stTargetDevice'||t.id==='stTargetQuery')return filterStudioTargets(n);
    if(t.id==='stName')draft.name=t.value;
    else if(!n)return;
    else if(t.id==='stSource'){if(t.value)wire(t.value,n.id);return;}
    else if(t.hasAttribute('data-unit')){
      units.set(n,t.value);props();return;
    }
    else if(t.dataset.when)n.from.find(x=>x.id===t.dataset.when).when=t.value;
    else if(t.dataset.outlet)node(t.dataset.outlet).from.find(x=>x.id===n.id).when=t.value;
    else if(k){
      if(k==='at'){
        const instant=new Date(t.value);
        n.value=t.value&&Number.isFinite(+instant)?String(+instant):'';
      }else if(k==='value'&&n.type==='timer'&&n.mode==='delay'){
        const seconds=Number(t.value)*durations[units.get(n)||'s'];
        n.value=t.value?String(Math.abs(seconds-Math.round(seconds))<1e-8?Math.round(seconds):seconds):'';
      }else if(k==='mode')setMode(n,t.value);
      else if(k==='separator')n[k]=readSeparator(t.value);
      else if(['topK','limit','priority','timeoutSec'].includes(k))n[k]=t.value===''?'':Number(t.value);
      else n[k]=t.value;
      if(k==='target')n.guard=choices[n.type].find(x=>x.id===t.value)?.guard;
      if(k==='space')delete n.folder;
      if(t.tagName==='SELECT')props();
    }else return;
    dirty=true;graph(t.tagName==='SELECT'?'':selected+':'+(k||t.id));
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
    draft={...draft,...result,history:[result]};dirty=false;savedGraph=serialize();lastTyped='';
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
    clearWire();chosen.clear();multiple=false;link='';branch='';drag=null;
    run=result;draft={id:run.versionId,name:run.name,version:run.version,nodes:run.nodes};dirty=false;link='';
    selected=step||run.single||run.nodes.find(n=>['failed','approval'].includes(run.states[n.id]?.status))?.id||run.nodes[0].id;
    draw();fit(true);watch();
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
    if(op==='refreshTargets')return refreshStudioTargets();
    if(op==='refreshResources')return refreshResources();
    if(op==='sourceUp'||op==='sourceDown'){
      const n=current();
      if(run||!n)return;
      const i=n.from.findIndex(x=>x.id===id),j=i+(op==='sourceUp'?-1:1);
      if(i<0||!n.from[j])return;
      [n.from[i],n.from[j]]=[n.from[j],n.from[i]];
      graph();props();return;
    }
    if(op==='close'){dlg.close();return;}
    if(op==='select'){focusNode(id);return;}
    if(op==='add')return add(id);
    if(op==='help')return modal('画布操作',`<section class="stGuide">
      <p>画布按连线决定上下游，可分支、汇合和调试。常规工作流按步骤或并行组派单，两边的模板和记录分别保存。</p>
      <p>选中线后，「断开连线」和删除键都只断开该线。选中卡片才会显示可用的「删除节点」。两种操作均可撤销。</p>
      <p>点左侧节点可接到选定节点之后。直接拖入画布或双击空白处，可新建独立起点。</p>
      <p>从卡片右边的圆点拖到另一张卡片，或点圆点后再点目标。条件的绿色出口为「是」，橙色为「否」。拖到空白处可接新节点。点击连线中间的加号可以插入节点或断开。</p><p>直接拖动线身绕开卡片。点线后拖动两端改接节点，拖动方块调整路径，点一下方块可移除。也可点加号选「改接起点」「改接终点」或「恢复自动布线」。</p>
      <p>拖空白处平移，按住 Ctrl 或 ⌘ 滚动缩放。Shift 点选或使用「多选」后一起移动、复制或删除。触屏也可在下游选择「添加上游」。</p>
      <p>⌘ / Ctrl + Z 撤销，Shift + Z 配合相同修饰键重做，⌘ / Ctrl + D 复制选中节点。Esc 取消连线或退出专注。编辑历史只保留在当前画布中。</p></section>`);
    if(op==='expand'){
      const wide=root.classList.toggle('stWide');
      root.querySelector('[data-st=expand]').textContent=wide?'退出专注':'专注';
      return fit(true);
    }
    if(run&&['multi','undo','redo','copyNodes','deleteNodes','insert','disconnect','arrange','connect','choose'].includes(op))return;
    if(op==='clearGroup'){chosen.clear();multiple=false;graph();props();return;}
    if(op==='multi'){clearWire();multiple=!multiple;link='';branch='';chosen.clear();if(selected)chosen.add(selected);graph();props();return;}
    if(op==='undo'||op==='redo')return rewind(op==='undo'?-1:1);
    if(op==='copyNodes')return duplicate();
    if(op==='arrange')return arrange();
    if(op==='handle')return adjustHandle(id);
    if(!run&&['changeStart','changeEnd','straighten'].includes(op)){
      const pair=insertion.from+':'+insertion.to,spec=connection(pair);
      if(!spec)throw Error('请重新选择连线');
      dlg.close();
      if(op==='straighten')delete spec.edge.points;
      selectWire(pair);
      if(op!=='straighten')adjustHandle(op==='changeStart'?'start':'end');
      return;
    }
    if(op==='insert'){
      selectWire(id);
      const [from,to]=id.split(':');
      return picker({from,to});
    }
    if(op==='choose'){const spec=insertion;dlg.close();return add(id,spec.x,spec.y,spec);}
    if(op==='disconnect'){const {from,to}=insertion;dlg.close();return disconnect(from+':'+to);}
    if(op==='disconnectWire')return disconnect(id);
    if(op==='deleteNodes')return wireKey?disconnect(wireKey):removeNodes([...selection()]);
    if(op==='connect'){const [from,when]=id.split(':');startLink(from,when);return;}
    if(op==='fit')return fit();
    if(op==='resetZoom'){scale(1);reveal(current());return;}
    if(op==='check')return inspectGraph();
    if(op==='locate'){dlg.close();link='';branch='';multiple=false;focusNode(id);return;}
    if(op==='plus'||op==='minus')return scale(zoom+(op==='plus'?0.1:-0.1));
    if(op==='link'){if(link){link='';branch='';graph();props();}else startLink(selected,'');return;}
    if(op==='var'){
      const t=el('Props').querySelector('[data-field=template]');
      if(t.value.length-(t.selectionEnd-t.selectionStart)+id.length+4>4000)throw Error('输入模板不能超过 4000 字');
      t.setRangeText('{{'+id+'}}',t.selectionStart,t.selectionEnd,'end');t.focus();
      current().template=t.value;dirty=true;graph();return;
    }
    if(op==='unlink')return disconnect(id+':'+selected);
    if(op==='save'){await save();el('Alert').textContent='已保存 v'+draft.version;return;}
    if(op==='run'||op==='single')return confirmRun(op==='single'?selected:'');
    if(op==='execute'){
      const input=el('Input').value;
      if(dirty||!draft.id)await save();
      return submit('start',{version:draft.id,input,single:id,confirmed:true});
    }
    if(['stop','approve','reject','retry','complete'].includes(op)){
      const note={stop:'将停止后续节点并撤销待领取任务。已发出的请求和运行中任务可能继续。',approve:'请核对节点输入，通过后将继续执行下游步骤。',
        complete:'旧版本已完成全部步骤，但运行状态尚未更新。确认后不会重做本次节点，可能触发上级流程或完成事件。',
        reject:'拒绝将停止整个流程，已完成的操作会保留。',retry:'可能重复计费或重复操作。请先到原系统核实执行结果，确认可以重新发送。'};
      modal(({stop:'停止流程',approve:'同意审批',reject:'拒绝审批',retry:'重试节点',complete:'确认完成旧版运行'})[op],
        `<p>${note[op]}</p>${['approve','reject'].includes(op)?block('待核对内容',run.states[selected].input):''}
          ${btn('decide','确认',op,'primary')}`);return;
    }
    if(op==='decide'){
      await call(id==='reject'?'approve':id,{id:run.id,revision:run.revision,confirmed:true,
        ...(id==='complete'?{}:{step:selected,accept:id==='approve'})},formKey);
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
    if(dirty&&!discard())return;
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
    if(changing&&(card||button?.dataset.port)){
      try{reconnect(wireKey,changing,card?.dataset.node||button.dataset.port,changing==='start'?button?.dataset.branch:'');}
      catch(ex){err(ex);}
      return;
    }
    if(card){
      try{
        if(link)wire(link,card.dataset.node);
        else if(!run&&(multiple||e.shiftKey))toggleNode(card.dataset.node);
        else focusNode(card.dataset.node);
      }catch(e){err(e);}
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
  const clamp=v=>Math.min(4000,Math.max(0,Math.round(v)));
  function point(e){
    const rect=el('Plane').getBoundingClientRect();
    return {x:(e.clientX-rect.left)/zoom,y:(e.clientY-rect.top)/zoom};
  }
  view.ondragover=e=>{if(!run)e.preventDefault();};
  view.ondrop=e=>{
    e.preventDefault();
    if(run||busy||!here())return;
    const type=e.dataTransfer.getData('application/x-clawpool-node');
    if(!Object.hasOwn(kinds,type))return;
    const {x,y}=point(e);
    try{add(type,x-90,y-45,{});}catch(e){err(e);}
  };
  view.ondblclick=e=>{
    if(busy||run||!here()||e.target.closest('button,[data-wire]'))return;
    const {x,y}=point(e);
    try{picker({x:clamp(x-90),y:clamp(y-45)});}catch(e){err(e);}
  };
  view.addEventListener('wheel',e=>{
    if(!(e.ctrlKey||e.metaKey)||busy||drag||!draft||!here())return;
    e.preventDefault();
    const r=view.getBoundingClientRect();
    scale(zoom*Math.exp(-e.deltaY/500),e.clientX-r.left,e.clientY-r.top);
  },{passive:false});
  view.onpointerdown=e=>{
    if(!draft||busy||drag||!e.isPrimary||e.button!==0)return;
    const port=e.target.closest('[data-port]'),card=e.target.closest('[data-node]');
    const base={pointer:e.pointerId,left:e.clientX,top:e.clientY};
    const hit=e.target.closest('[data-wire],[data-handle],.stInsert');
    if(hit&&!run){
      drag={...base,pair:hit.dataset.wire||(hit.dataset.st==='insert'?hit.dataset.key:wireKey),
        insert:hit.dataset.st==='insert',handle:hit.dataset.handle,origin:point(e)};
      return;
    }
    if(!port&&!card&&!e.target.closest('button')&&wireKey){clearSelection();graph();props();}
    if(changing)return;
    if(port&&!run){
      drag={...base,port:port.dataset.port,when:port.dataset.branch};return;
    }
    if(card){
      if(run||link)return;
      const id=card.dataset.node,ids=chosen.has(id)?chosen:new Set([id]);
      const group=draft.nodes.filter(n=>ids.has(n.id)).map(n=>({n,x:n.x,y:n.y}));
      const bends=group.flatMap(({n})=>n.from.filter(edge=>ids.has(edge.id)).flatMap(edge=>edge.points||[]))
        .map(n=>({n,x:n.x,y:n.y}));
      drag={...base,id,group,bends};
      return;
    }
    if(e.target.closest('button')||e.pointerType==='touch')return;
    drag={...base,pan:true,x:view.scrollLeft,y:view.scrollTop};
  };
  view.onpointermove=e=>{
    if(!drag||drag.pointer!==e.pointerId)return;
    const dx=e.clientX-drag.left,dy=e.clientY-drag.top;
    if(!drag.moved&&Math.hypot(dx,dy)<5)return;
    if(!drag.moved){
      view.setPointerCapture(e.pointerId);drag.moved=true;view.classList.add('stMoving');
    }
    if(drag.pair)moveWire(drag,e);
    else if(drag.pan){
      view.scrollTo(drag.x-dx,drag.y-dy);
    }else if(drag.port){
      const n=node(drag.port),p=point(e);
      el('Ghost').setAttribute('d',curve(n.x+182,exitY(n,drag.when),p.x,p.y));
    }else{
      clearWire();selected=drag.id;if(!chosen.has(selected))chosen.clear();
      const xs=drag.group.map(x=>x.x),ys=drag.group.map(x=>x.y);
      const move=(d,values)=>Math.min(4000-Math.max(...values),Math.max(-Math.min(...values),Math.round(d/zoom)));
      const mx=move(dx,xs),my=move(dy,ys);
      for(const {n,x,y} of drag.group){n.x=x+mx;n.y=y+my;}
      for(const {n,x,y} of drag.bends){n.x=limitPoint(x+mx);n.y=limitPoint(y+my);}
      graph();
    }
  };
  function finish(e,cancel){
    if(!drag||drag.pointer!==e.pointerId)return;
    const d=drag;drag=null;view.classList.remove('stMoving');
    if(d.pair)return finishWire(d,e,cancel);
    if(!d.moved)return;
    if(d.id){
      if(cancel)for(const {n,x,y} of [...d.group,...d.bends]){n.x=x;n.y=y;}
      graph();props();
    }else if(d.port){
      el('Ghost').removeAttribute('d');
      if(cancel)return;
      const target=document.elementFromPoint(e.clientX,e.clientY);
      if(!target||!view.contains(target))return;
      const card=target.closest('[data-node],[data-port]'),{x,y}=point(e);
      try{
        if(card)wire(d.port,card.dataset.node||card.dataset.port,d.when);
        else picker({from:d.port,when:d.when,x:clamp(x-15),y:clamp(y-45)});
      }catch(e){err(e);}
    }
  }
  view.onpointerleave=()=>{if(!drag?.moved)drag=null;};
  view.onpointerup=e=>finish(e,false);
  view.onpointercancel=view.onlostpointercapture=e=>finish(e,true);
  root.boardKey=e=>{
    if(!here()||!draft||busy||drag||e.isComposing||e.defaultPrevented||document.querySelector('dialog[open]')||
      e.target.closest('input,textarea,select,[contenteditable=true]'))return;
    const key=e.key.toLowerCase(),mod=e.metaKey||e.ctrlKey;
    let op;
    if(key==='escape'){
      if(wireKey){clearSelection();graph();props();return;}
      if(link||multiple||chosen.size){chosen.clear();multiple=false;link='';branch='';graph();props();return;}
      if(root.classList.contains('stWide'))op='expand';
    }else if(!run){
      if(mod&&key==='z')op=e.shiftKey?'redo':'undo';
      if(mod&&key==='y')op='redo';
      if(mod&&key==='d'&&selected)op='copyNodes';
      if((key==='delete'||key==='backspace')&&view.contains(e.target)){
        e.preventDefault();
        if(!e.repeat&&(wireKey||selection().size))op='deleteNodes';
      }
    }
    if(!op)return;
    e.preventDefault();
    root.querySelector('[data-st="'+op+'"]')?.click();
  };
  reload().then(async()=>{
    const id=hash.split('/')[1];
    err();
    if(id)await detail(id);
    else if(list.flows.length)openDraft(await call('version',{id:list.flows[0].id}),false);
    else reset(0);
  }).catch(e=>{if(here()){err(e);el('Top').innerHTML=btn('reload','重新加载');root.onclick=()=>{root.remove();renderStudio();};}});
}
document.addEventListener('keydown',e=>document.getElementById('studio')?.boardKey?.(e));
window.addEventListener('beforeunload',event=>{
  if(document.getElementById('studio')?.hasChanges?.()){event.preventDefault();event.returnValue=true;}
});
