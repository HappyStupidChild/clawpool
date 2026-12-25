'use strict';
function renderTeams(force=false){
  if(page!=='teams'||!canOpen('teams'))return;
  const [,part,project]=location.hash.split('/'),projectsOnly=part==='projects';
  const id=(projectsOnly?project:part)||'',route=projectsOnly?'teams/projects':'teams';
  if($('#tmRoot')?.refreshTeams&&$('#tmRoot').dataset.project===route+'/'+id)return $('#tmRoot').refreshTeams(force);
  const host=$('#content'),owner=pool.user.id,auth=activeToken;
  views.delete(host);
  host.innerHTML=`<section id="tmRoot"><div class="tmBar">${projectsOnly||id?'<a href="#teams">团队协作</a>':''}${id?'<a href="#teams/projects">项目管理</a>':''}<a href="#agents">智能体目录</a>
    <a href="#workflows">工作流</a><a href="#drive">文件管理</a></div>
    ${projectsOnly&&!id?`<div class="tmFilters">
      <input type="search" id="tmProjectSearch" placeholder="搜索项目、团队或发起人" aria-label="搜索项目">
      <select id="tmOwner" aria-label="项目范围"><option value="">全部项目</option><option value="self">我发起的</option></select>
      <select id="tmStatus" aria-label="项目状态"><option value="">所有状态</option></select>
      <button type="button" id="tmReset">清除筛选</button></div>`:''}
    <div id="tmError" role="alert"></div><div id="tmData">正在读取${projectsOnly||id?'项目':'团队'}…</div></section>`;
  const root=$('#tmRoot'),body=$('#tmData'),error=$('#tmError');
  root.dataset.project=route+'/'+id;
  const current=()=>root.isConnected&&page==='teams'&&canOpen('teams')&&owner===pool?.user.id&&auth===activeToken&&auth===sessionStorage.getItem(tokenKey);
  let data,next=0,seq=0,busy=false;
  const statuses={...states,pending:'未开始',inspect:'待验收',closed:'已终止',accepted:'已交付'};
  const label=s=>statuses[s]||'待核对';
  const option=(id,label,selected)=>`<option value="${esc(id)}" ${selected?'selected':''}>${esc(label)}</option>`;
  const btn=(op,text,k='',extra='')=>`<button type="button" data-tm="${op}" data-key="${esc(k)}" ${extra}>${text}</button>`;
  const badge=s=>`<span class="tmState" data-state="${esc(s)}">${label(s)}</span>`;
  const stamp=t=>new Date(t).toLocaleString('zh-CN',{hour12:false});
  const tree=members=>members.map(x=>`<div class="tmPerson"><b>${esc(x.role)}</b><span>${esc(x.key)}</span><small>${x.supervisor?'上级 '+esc(x.supervisor):'团队负责人'}</small></div>`).join('');
  const lanes=[['进行中',['running','review']],['待处理',['inspect','failed','cancelled']],['已结束',['closed','accepted']]];
  function roster(){
    const {teams,projects}=data;
    // Count only projects visible to this account, using the board's status groups.
    const summary=lanes.slice(0,2).map(([title,kinds])=>
      `<span>${title} <b>${projects.filter(r=>kinds.includes(r.status)).length}</b></span>`).join('');
    return `<div class="tmHeader"><h2>智能体团队 · ${teams.length}</h2>${btn('create','新建团队','','class="primary"')}</div>
      <a class="tmSummary" href="#teams/projects"><span>${summary}</span><strong>项目管理 ${icon('next')}</strong></a>
      <div class="tmTeams">${teams.map(t=>`<article class="panel"><div class="tmHeader"><h3>${esc(t.name)}${t.archived?' · 已归档':''}</h3>
        <div class="tmBtns">${isAdmin()||t.owner===owner?btn('edit','设置',t.id)+btn('archive',t.archived?'恢复':'归档',t.id):''}${t.archived?'':btn('start','发起项目',t.id)}</div></div>
        <div class="tmRoster">${tree(t.members)}</div><p>团队约定 · ${esc(t.memory||'未设置')}</p></article>`).join('')||'<p>点击「新建团队」，选择一位负责人和至少一位成员。可以跨设备组合不同岗位。</p>'}</div>`;
  }
  function board(){
    const q=$('#tmProjectSearch').value.trim().toLowerCase(),state=$('#tmStatus').value,mine=$('#tmOwner').value;
    const projects=data.projects.filter(r=>
      (!q||[r.name,r.team,r.owner].some(v=>v.toLowerCase().includes(q)))&&
      (!mine||r.owner===owner)&&(!state||r.status===state));
    const ready=data.teams.some(t=>!t.archived);
    return `<div class="tmHeader"><div><h2>协作项目</h2><p>${ready?'负责人拆解目标，成员按层级分工。每轮由负责人汇总，发起人验收。':'请先在「团队协作」新建或恢复团队，再发起项目。'}</p></div>
      ${ready?btn('start','发起项目','','class="primary"'):''}</div>
      <div class="tmBoard">${lanes.map(([title,kinds])=>{
        const rows=projects.filter(r=>kinds.includes(r.status));
        return `<section><h3>${title} · ${rows.length}</h3>${rows.map(r=>`<a class="panel tmProject" href="#${route}/${esc(r.id)}"><div class="tmHeader"><b>${esc(r.name)}</b>${badge(r.status)}</div>
          <p>${esc(r.team)} · ${r.mode==='parallel'?'分层并行':'顺序协作'}</p>
          <progress max="${r.total}" value="${r.done}"></progress><small>${r.done} / ${r.total} 步完成 · ${esc(r.owner)}</small></a>`).join('')||'<p>暂无项目</p>'}</section>`;
      }).join('')}</div>`;
  }
  if(projectsOnly&&!id){
    const search=$('#tmProjectSearch'),filter=$('#tmStatus'),scope=$('#tmOwner');
    filter.insertAdjacentHTML('beforeend',['running','review','inspect','failed','cancelled','accepted','closed'].map(k=>option(k,label(k))).join(''));
    const redraw=()=>{if(current()&&data)update(body,board());};
    search.oninput=scope.onchange=filter.onchange=redraw;
    $('#tmReset').onclick=()=>{search.value=scope.value=filter.value='';redraw();};
  }
  function detail(){
    const r=data,own=owner===r.owner;
    const done=['inspect','failed','cancelled'].includes(r.status);
    const actions=done&&own?(r.status==='inspect'?btn('accept','验收交付','','class="primary"'):'')+btn('rerun','整轮重做'):'';
    const names={start:'目标拆解',rerun:'整轮重做',delegate:'补充委派',return:'退回修改'};
    return `<article class="panel"><div class="tmHeader"><h2>${esc(r.name)}</h2>${badge(r.status)}</div>
      <p>${esc(r.team.name)} · ${esc(r.owner)} · ${r.mode==='parallel'?'分层并行':'顺序协作'}</p>
      <p class="tmGoal">${esc(r.goal)}</p><p>团队约定 · ${esc(r.team.memory||'未设置')}</p><p>项目记忆 · ${esc(r.memory||'未设置')}</p>
      <div class="tmBtns">${r.space?`<a href="#drive/${esc(r.space)}">项目文件 · 引用 ${r.files.length} 份</a>`:''}
      ${own&&!r.accepted?btn('memory','更新记忆'):''}${actions}${done?btn('close','终止项目'):''}</div>
      ${r.accepted?`<p>${r.accepted<0?'终止原因':'审核意见'} · ${esc(r.review||'通过')}${r.delivery?' · 已写入项目文件':''}</p>`:''}
      <div class="tmRoster">${tree(r.team.members)}</div></article>
      ${r.runs.map((run,index)=>`<article class="panel"><div class="tmHeader"><h3>第 ${run.round} 轮 · ${names[run.kind]}</h3>
        <a href="#workflows/${esc(run.flow)}">流程详情与控制 ↗</a></div><p>${stamp(run.created)} ${esc(run.note)}</p>
        ${run.steps.map(s=>{
          const editable=own&&done&&index===0&&s.status==='succeeded';
          const offers=editable?s.offers.map((o,i)=>btn('delegate','核对委派 → '+esc(o.to),s.jobId,'data-offer="'+i+'"')).join(''):'';
          return `<section class="tmStep"><div><b>${s.step}. ${esc(s.key)}</b>${s.parallel?' · 同组并行':''} ${badge(s.status)}<p>${esc(s.excerpt||'')}</p></div>
            <div class="tmBtns">${s.jobId?btn('job','查看任务',s.jobId):''}${editable?btn('return','退回',s.jobId)+btn('delegate','委派',s.jobId)+offers:''}</div></section>`;
        }).join('')}</article>`).join('')}`;
  }
  async function load(){
    const ticket=++seq;
    next=Date.now()+5000;
    try{
      const result=await request('teams/'+(id?'detail':'list'),id?{id}:{});
      if(!current()||ticket!==seq||!operationOnline())return;
      data=result;error.textContent='';update(body,id?detail():projectsOnly?board():roster());
    }catch(e){if(current()&&ticket===seq)error.textContent=e.status?e.message:'团队或项目暂未同步，正在自动重试。';}
  }
  function dialog(title,html,label,op,payload){
    let retry;
    edit(title,`<div class="tmForm">${html}</div>`,label,async f=>{
      if(!current()||busy||!operationOnline())throw Error('请检查连接和当前账号');
      const d=payload(f),json=JSON.stringify(d);
      if(retry?.json!==json)retry={json,key:crypto.randomUUID()};
      busy=true;seq++;
      try{
        const result=await request('teams/'+op,d,retry.key);
        if(!current())return;
        if(op==='start')location.hash='teams/projects/'+result.id;
        else await load();
        return result.flow?'已创建新一轮协作任务':'已保存';
      }finally{busy=false;}
    });
  }
  function configure(t){
    const {roster}=data;
    const last=t?.members||[];
    const rows=last.map(m=>({...m}));
    const choose=()=>roster.map(a=>option(a.key,a.label+(a.ready?'':' · 暂不可接单'))).join('');
    dialog(t?'调整团队':'新建团队',`<label>团队名称<input name="name" required maxlength="64" value="${esc(t?.name||'')}"></label>
      <label>团队约定<textarea name="memory" maxlength="1000" rows="2" placeholder="每轮共享，例如统一报告格式与引用规则">\n${esc(t?.memory||'')}</textarea></label>
      <small>所有正式管理员和运维员可使用团队约定。不要填写凭据。调整只影响新项目。</small>
      <label>选择成员<select id="tmPick">${choose()||option('','没有已确认的智能体')}</select></label>
      <button type="button" id="tmAppend">加入团队</button>
      <small>选择 2 至 10 位成员，保留一位负责人。直属上级从团队内选择。</small><div id="tmMembers"></div>`,'保存团队','save',f=>{
        sync();
        return {...(t?{id:t.id,revision:t.revision}:{}),archived:false,name:f.get('name').trim(),memory:f.get('memory'),members:rows};
      });
    function sync(){
      for(const [i,r] of rows.entries()){
        r.role=$('#tmRole'+i).value.trim();r.supervisor=$('#tmLeader'+i).value;
      }
    }
    function paint(){
      const host=$('#tmMembers');
      host.innerHTML=rows.map((r,i)=>`<section><div class="tmHeader"><b>${esc(r.key)}</b><button type="button" data-remove-member="${i}">移除</button></div>
        ${roster.some(a=>a.key===r.key&&a.identity===r.identity)?'':'<small>身份已变更或成员不可用，请移除后重新核对。</small>'}
        <label>岗位分工<input id="tmRole${i}" maxlength="64" required value="${esc(r.role)}"></label>
        <label>直属上级<select id="tmLeader${i}">${option('','本人为负责人',!r.supervisor)}${rows.filter(a=>a.key!==r.key).map(a=>option(a.key,a.key,a.key===r.supervisor)).join('')}</select></label></section>`).join('');
      host.onclick=e=>{const i=e.target.dataset.removeMember;if(i!==undefined){sync();rows.splice(+i,1);paint();}};
    }
    paint();
    $('#tmAppend').onclick=()=>{
      const a=roster.find(x=>x.key===$('#tmPick').value);
      if(!a||rows.length>=10||rows.some(r=>r.key===a.key))return $('#editError').textContent='请选择尚未加入的成员，最多 10 位';
      $('#editError').textContent='';sync();
      rows.push({key:a.key,identity:a.identity,role:'',supervisor:rows.find(r=>!r.supervisor)?.key||''});
      paint();
      $('#tmPick').value=roster.find(x=>!rows.some(r=>r.key===x.key))?.key||'';
    };
  }
  function start(teamId){
    const {teams,spaces}=data;
    const selectedFiles=new Map();
    dialog('发起协作项目',`<label>名称<input name="name" maxlength="64" required></label>
      <label>协作团队<select name="team" id="tmTeam">${teams.filter(t=>!t.archived).map(t=>option(t.id,t.name,t.id===teamId)).join('')}</select></label>
      <small id="tmPlan"></small>
      <label>项目目标<textarea name="goal" rows="3" required maxlength="1800"></textarea></label>
      <label>项目记忆<textarea name="memory" rows="2" maxlength="1000" placeholder="共享范围、共同假设和历史决定"></textarea></label>
      <label>协作方式<select name="mode"><option value="parallel">先上级后下级，同层并行</option><option value="serial">逐项执行并交接前序成果</option></select></label>
      <label>共享文件空间<select id="tmSpace" name="space">${option('','本次不使用项目文件')+spaces.map(s=>option(s.id,s.name)).join('')}</select></label>
      <div id="tmFind" hidden><label>筛选项目文件<input id="tmQuery" maxlength="120"></label>
        <button type="button" id="tmSearch">搜索</button><small id="tmPicked"></small>
        <div id="tmFiles"></div><div class="tmBtns"><button type="button" id="tmPrev">上一页</button><button type="button" id="tmNext">下一页</button></div></div><small>选择的版本将发送给所有成员，最多 6 份。项目空间可由管理员在文件管理创建。确认后立即派单并计入用量。</small>`,
    '确认并启动','start',f=>({name:f.get('name').trim(),team:f.get('team'),revision:teams.find(t=>t.id===f.get('team')).revision,
      goal:f.get('goal'),memory:f.get('memory'),mode:f.get('mode'),space:f.get('space'),files:[...selectedFiles.keys()]}));
    const team=$('#tmTeam'),space=$('#tmSpace'),files=$('#tmFiles');
    team.onchange=()=>{
      const t=teams.find(t=>t.id===team.value);
      $('#tmPlan').textContent=(t.members.length+1)+' 个步骤 · '+t.members.map(m=>m.key+'（'+m.role+'）').join('、');
    };
    team.onchange();
    let ticket=0,page=1,q='';
    const count=()=>$('#tmPicked').textContent='已选 '+selectedFiles.size+' / 6 · '+[...selectedFiles.values()].join('、');
    files.onchange=e=>{
      const el=e.target;
      if(!el.checked)selectedFiles.delete(el.value);
      else if(selectedFiles.size>=6)el.checked=false;
      else selectedFiles.set(el.value,el.parentElement.textContent.trim());
      count();
    };
    space.onchange=()=>{
      selectedFiles.clear();q=$('#tmQuery').value='';count();$('#tmFind').hidden=!space.value;void find(1);
    };
    $('#tmSearch').onclick=()=>{q=$('#tmQuery').value;void find(1);};
    $('#tmPrev').onclick=()=>void find(page-1);
    $('#tmNext').onclick=()=>void find(page+1);
    async function find(n){
      const i=++ticket;
      files.replaceChildren();
      $('#save').disabled=false;
      if(!space.value)return;
      $('#save').disabled=true;
      files.textContent='正在读取项目文件…';
      try{
        const {items,more}=await request('teams/files',{space:space.value,q,page:n});
        if(!files.isConnected||i!==ticket||!current())return;
        page=n;$('#tmPrev').disabled=page<=1;$('#tmNext').disabled=!more;
        files.innerHTML=items.map(x=>`<label><input type="checkbox" name="file" value="${esc(x.head)}" ${selectedFiles.has(x.head)?'checked':''}>${esc(x.name)} · ${esc(x.head.slice(-8))}</label>`).join('')||'暂无项目文件';
        $('#save').disabled=false;
      }catch(e){if(files.isConnected&&i===ticket)files.textContent=e.message;}
    };
  }
  function act(b){
    const {tm:op,key,offer}=b.dataset;
    if(!data||!operationOnline())return;
    if(op==='create')return configure();
    if(op==='start')return start(key);
    if(['edit','archive'].includes(op)){
      const t=data.teams.find(x=>x.id===key);
      if(op==='edit')return configure(t);
      const action=t.archived?'恢复':'归档';
      return dialog(action+'团队 · '+t.name,'<p>已发起的项目继续使用启动时的成员和约定。</p>',action,'save',()=>{
        const {id,name,revision,memory,members}=t;return {id,name,revision,memory,members,archived:!t.archived};
      });
    }
    if(op==='job')return void openScopedDetail(key,{fromQuick:true});
    const r=data,ref={id:r.id,flow:r.flow,revision:r.revision};
    if(op==='memory')return dialog('更新项目记忆',`<label>从下一轮开始使用<textarea rows="6" name="memory" maxlength="1000">\n${esc(r.memory)}</textarea></label>`,'保存',op,f=>({...ref,memory:f.get('memory')}));
    if(op==='accept')return dialog('验收交付',`<p>请先查看汇总任务的完整结果。验收后项目结束。</p>
      <label>审核意见<textarea name="note" maxlength="500"></textarea></label>
      ${r.space?'<label><input type="checkbox" name="publish"> 将最终答复以 Markdown 文件写入项目根目录，所有有权成员可见</label>':''}`,
      '确认验收',op,f=>({...ref,note:f.get('note'),publish:f.has('publish')}));
    if(op==='close')return dialog('终止项目','<label>记录原因<textarea name="note" required maxlength="500"></textarea></label><p>保留全部历史，不发布交付物，不能再重做。</p>','确认终止',op,f=>({...ref,note:f.get('note')}));
    if(op==='rerun')return dialog('整轮重做','<p>原成果保留。所有成员将按原目标、原文件版本和当前项目记忆重新执行。可能再次产生费用或外部操作。</p>','重新派单',op,()=>ref);
    const from=r.runs[0].steps.find(s=>s.jobId===key),suggestion=from?.offers[offer];
    const back=op==='return';
    dialog(back?'退回重做':'补充委派',`<p>来源 ${esc(from.key)} · 第 ${from.step} 步</p><label>接收成员<select name="to">
      ${r.team.members.map(x=>option(x.key,x.key+' · '+x.role,x.key===(suggestion?.to||(back?from.key:'')))).join('')}</select></label>
      <label>具体要求<textarea rows="4" required name="note" maxlength="600">\n${esc(suggestion?.note||'')}</textarea></label>
      <small>将完整来源成果、项目资料和记忆交给选定成员，新答复将由负责人汇总。请先核对建议内容及授权。</small>`,
      '确认派单',op,f=>({...ref,source:key,note:f.get('note'),to:f.get('to')}));
  }
  root.onclick=e=>{
    const b=e.target.closest('button[data-tm]');
    if(b&&current()&&!busy)act(b);
  };
  root.refreshTeams=(force=false)=>{
    if(!current()||document.hidden)return;
    if(!operationOnline()){
      seq++;next=0;
      error.textContent='连接中断，恢复后自动刷新团队和项目。';
      return;
    }
    if(!busy&&!document.querySelector('dialog[open]')&&(force||Date.now()>=next))return load();
  };
  return root.refreshTeams(true);
}
