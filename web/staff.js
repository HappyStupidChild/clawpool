'use strict';
function renderStaff(){
  if(page!=='staff'||!canOpen('staff'))return;
  if($('#staffRoot')?.refreshStaff)return $('#staffRoot').refreshStaff();
  const host=$('#content'),owner=pool.user.id,auth=activeToken,admin=isAdmin();
  views.delete(host);
  host.innerHTML=`<section id="staffRoot"><div class="panel sfHeading"><div><h2>AI 员工</h2><p>按设备与智能体分别建档，工作量统计近 30 天已记录的执行尝试。</p></div>
    <div class="sfButtons"><a href="#teams">团队协作</a>${admin?'<a href="#openclaw/moves">交接记录</a><button data-sf="plans">创建记录</button><button data-sf="batch" class="primary">批量创建</button>':''}</div></div>
    <div id="sfFilters"><input id="sfSearch" type="search" aria-label="搜索员工" placeholder="搜索员工、岗位或技能">
      <select id="sfDept" aria-label="所属部门"></select><select aria-label="员工状态" id="sfState"><option value="">所有状态</option><option value="active">在职</option><option value="leave">休假</option><option value="inactive">停用</option></select>
      <button data-sf="reload">刷新</button></div>
    <div id="sfError" role="alert"></div><div id="sfList">读取员工档案…</div><div id="sfPages" class="sfButtons"></div></section>`;
  const root=$('#staffRoot'),error=$('#sfError');
  const current=()=>root.isConnected&&page==='staff'&&owner===pool?.user.id&&auth===activeToken&&auth===sessionStorage.getItem(tokenKey)&&canOpen('staff');
  const pictures={user:'👤',book:'📚',chart:'📊',globe:'🌐',lab:'🔬',code:'💻',art:'🎨',check:'📋'};
  const names={active:'在职',leave:'休假',inactive:'停用'};
  const outcomes={succeeded:'完成',failed:'失败',running:'执行中',uncertain:'待核查'};
  const btn=(action,title,k='',extra='')=>`<button type="button" data-sf="${action}" data-key="${esc(k)}" ${extra}>${title}</button>`;
  const option=(id,label,selected)=>`<option value="${esc(id)}" ${selected?'selected':''}>${esc(label)}</option>`;
  const when=t=>new Date(t).toLocaleString('zh-CN',{hour12:false});
  const cost=v=>v==null?'未计价':'$'+v.toFixed(4);
  const schedule=s=>s?s.days.map(i=>'一二三四五六日'[i-1]).join('、')+' '+s.start+'–'+s.end+(s.start>s.end?' 次日':'')+' · '+s.zone:'全天';
  let data,index=1,seq=0,next=0;
  const member=id=>data.items.find(x=>x.identity===id);
  const pos=x=>x.roles.map(id=>data.positions.find(p=>p.id===id&&p.department===x.department)?.name||id);
  function card(x){
    const {profile:r,stats:s}=x,done=s?.done||0,all=(s?.attempts||0)-(s?.running||0);
    const leader=member(r.supervisor);
    return `<article class="panel"><div class="sfRow"><span class="sfAvatar">${pictures[r.avatar]}</span>
      <div><h3>${esc(x.name)}</h3><small>${esc(x.key)} · ${esc(x.department||'未分部门')}</small></div>
      <b class="sfState" data-mode="${r.state}">${esc(x.status)}</b></div>
      <div><strong>${esc(pos(x).join('、')||'未分配岗位')}</strong><p>${esc(r.duties||'未填写职责')}</p></div>
      <div class="sfMeta"><p>主管　${leader?esc(leader.name+' · '+leader.key):r.supervisor?'归属已变更，请重新指定':'未设置'}</p>
        <p>班次　${esc(schedule(r.shift))}</p><p>模型　${esc(x.model||'未上报')}</p><p>技能　${esc(x.skills.slice(0,3).join('、')||'暂无可用技能报告')}${x.skills.length>3?' 等 '+x.skills.length+' 项':''}</p>
        ${x.libraries?.length?`<p>绑定知识库　${x.libraries.map(k=>`<a href="#knowledge/${esc(k.id)}">${esc(k.title)}</a>`).join('、')}</p>`:''}</div>
      <div class="sfMetrics">
        <div><b>${done} / ${all}</b><small>完成 / 已结束</small></div><div><b>${all?Math.round(100*done/all)+'%':'—'}</b><small>完成率</small></div>
        <div><b>${cost(s?.cost)}</b><small>已知费用</small></div><div><b>${s?.ratings?s.score.toFixed(1)+' / 5':'—'}</b><small>人工评分</small></div></div>
      <div class="sfButtons sfActions"><a href="#nodes/${esc(x.node)}/agents/${esc(x.agent)}">设备配置</a>${canOpen('skillMarket')?'<a href="#skillMarket">技能市场</a>':''}
        ${btn('work','成果与评价',x.identity)}${admin?btn('edit','编辑与调岗',x.identity)+btn('copy','复制员工',x.identity)+btn('move','迁移员工',x.identity):''}</div></article>`;
  }
  function draw(){
    const query=$('#sfSearch').value.trim().toLowerCase(),state=$('#sfState').value,department=$('#sfDept').value;
    const items=data.items.filter(x=>(!department||x.department===department)&&(!state||x.profile.state===state)&&
      [x.key,x.name,x.model,x.sourceName,x.profile.duties,...pos(x),...x.roles,...x.skills,...(x.libraries||[]).map(k=>k.title)].some(s=>s?.toLowerCase().includes(query)));
    const pages=Math.max(1,Math.ceil(items.length/24));
    index=Math.max(1,Math.min(index,pages));
    update($('#sfList'),items.slice((index-1)*24,index*24).map(card).join('')||'<p>未找到匹配的智能体，请检查筛选条件与设备接入状态。</p>');
    update($('#sfPages'),`<small>共 ${items.length} 位 · ${index} / ${pages}</small>${pages>1?btn('prev','上一页','',index===1?'disabled':'')+btn('next','下一页','',index===pages?'disabled':''):''}`);
  }
  async function read(op,d={}){
    const r=await request('staff/'+op,d);
    if(!current())throw Error('账号或页面已切换');
    return r;
  }
  async function load(){
    const ticket=++seq;next=Date.now()+15000;
    try{
      const result=await read('list');if(ticket!==seq)return;
      data=result;error.textContent='';
      const dept=$('#sfDept'),last=dept.value;
      update(dept,option('','所有部门')+[...new Set(data.items.map(x=>x.department).filter(Boolean))].sort().map(v=>option(v,v)).join(''));
      if([...dept.options].some(o=>o.value===last))dept.value=last;
      draw();
    }catch(e){if(current()&&ticket===seq)error.textContent=e.message;}
  }
  function editorFor(title,html,button,op,body){
    let retry;
    edit(title,`<div class="sfForm">${html}</div>`,button,async f=>{
      if(!current()||!operationOnline())throw Error('请检查页面和登录状态');
      const d=body(f),json=JSON.stringify(d);
      if(json!==retry?.json)retry={json,id:crypto.randomUUID()};
      await request('staff/'+op,d,retry.id);
      if(!current())return;
      await load();
      return op==='provision'?'已提交创建批次，请查看创建记录':'已保存';
    });
  }
  function profile(x){
    const r=x.profile,s=r.shift;
    const roles=data.positions.filter(p=>p.department===x.department);
    for(const id of x.roles)if(!roles.some(p=>p.id===id))roles.push({id,name:'已归档或未登记'});
    const targets=data.items.filter(y=>y.identity!==x.identity&&y.department===x.department);
    const zones=[...new Set([s?.zone,'Asia/Shanghai','Asia/Hong_Kong','Asia/Tokyo','UTC',...(Intl.supportedValuesOf?.('timeZone')||[])].filter(Boolean))];
    editorFor('员工档案 · '+x.key,`<small>部门随设备归属。这里的姓名用于平台档案，OpenClaw 上报名称为 ${esc(x.sourceName||x.agent)}。</small>
      <label>显示姓名<input name="name" maxlength="64" value="${esc(r.name)}" placeholder="留空使用上报名称"></label>
      <div class="sfPair"><label>头像<select name="avatar">${data.avatars.map(a=>option(a,pictures[a],a===r.avatar)).join('')}</select></label>
      <label>任职状态<select name="state">${Object.entries(names).map(([id,name])=>option(id,name,id===r.state)).join('')}</select></label></div>
      <label>直属领导<select name="supervisor">${option('','未设置')+targets.map(y=>option(y.identity,y.name+' · '+y.key,y.identity===r.supervisor)).join('')}</select></label>
      <label>职责<input name="duties" maxlength="480" value="${esc(r.duties)}"></label>
      <b>本部门岗位</b><div class="sfChoices">${roles.map(p=>`<label><input type="checkbox" name="roles" value="${esc(p.id)}" ${x.roles.includes(p.id)?'checked':''}>${esc(p.name+' · '+p.id)}</label>`).join('')||'请先在岗位管理创建岗位'}</div>
      <label><input id="sfShift" type="checkbox" name="schedule" ${s?'checked':''}> 仅在指定时段接单</label>
      <div id="sfHours" ${s?'':'hidden'}><label>时区<select name="zone">${zones.map(z=>option(z,z,z===(s?.zone||'Asia/Shanghai'))).join('')}</select></label>
        <div class="sfChoices">${[1,2,3,4,5,6,7].map(d=>`<label><input type="checkbox" name="days" value="${d}" ${(s?s.days.includes(d):d<=5)?'checked':''}>周${'一二三四五六日'[d-1]}</label>`).join('')}</div>
        <div class="sfPair"><label>开始<input name="start" type="time" value="${s?.start||'09:00'}"></label><label>结束<input name="end" type="time" value="${s?.end||'18:00'}"></label></div></div>
      <small>结束早于开始时跨到次日。休假、停用和非工作时间暂停新领取，在途任务继续。调整岗位会影响实际派单范围。</small>`,'保存并应用','save',f=>({
        identity:x.identity,revision:x.revision,roles:f.getAll('roles'),
        profile:{name:f.get('name').trim(),duties:f.get('duties').trim(),state:f.get('state'),avatar:f.get('avatar'),supervisor:f.get('supervisor'),
          shift:f.has('schedule')?{days:f.getAll('days').map(Number),zone:f.get('zone'),start:f.get('start'),end:f.get('end')}:null}
      }));
    $('#sfShift').onchange=e=>{$('#sfHours').hidden=!e.target.checked;};
  }
  function handoff(x,move){
    const source=pool.nodes.find(n=>n.id===x.node);
    const from=source?.machine?.agents?.find(a=>a.id===x.agent);
    const allowed=(source?.agents.includes(x.agent)||from?.scheduleHold)&&source.online&&!source.paused;
    const targets=pool.nodes.filter(n=>n.online&&!n.paused&&!n.mock&&!n.setupPending&&n.department===x.department&&
      (!move||n.id!==x.node)&&n.machine?.managed&&n.machine.delegation).sort((a,b)=>Number(b.id===x.node)-Number(a.id===x.node));
    const title=(move?'迁移员工':'复制员工')+' · '+x.name;
    if(!allowed||!targets.length){
      info(title,`<div class="sfForm"><p>${!allowed?'请检查来源设备是否在线、是否暂停，以及智能体的接单授权。':
        '请先接入同部门可管理的在线设备。迁移时目标须为另一台设备。'}</p><a href="#nodes">查看节点管理</a></div>`);
      return;
    }
    const suggest=n=>{
      const id=x.agent.toLowerCase().replace(/^[^a-z]/,'a');
      const free=s=>!['main','default','prototype','constructor'].includes(s)&&!n.machine.agents.some(a=>a.id.toLowerCase()===s);
      if(move&&free(id))return id;
      const base=id.slice(0,52);
      for(let i=1;i<=512;i++){
        const next=base+'-copy'+(i===1?'':'-'+i);
        if(free(next))return next;
      }
      return '';
    };
    const presets=targets.map(n=>option(n.id,(n.name||n.id)+(n.name?' · '+n.id:'')+(n.id===x.node?' · 当前设备':''))).join('');
    const name=move?x.name:x.name+' 副本';
    let preview;
    const action='检查并预览';
    edit(title,`<div class="sfForm" id="sfTransfer">
      <section class="sfOrigin"><b>${esc(x.key)} · ${esc(x.department||'未分部门')}</b>
      <p>${esc(pos(x).join('、')||'未分配岗位')} · ${esc(x.model||'未报告模型')}</p>
      <small>${names[x.profile.state]} · ${esc(schedule(x.profile.shift))}</small></section>
      <label>目标设备<select name="target" required>${presets}</select></label>
      <div class="sfPair"><label>新智能体 ID<input name="member" maxlength="64" required pattern="[a-z][a-z0-9_\\-]*" value="${esc(suggest(targets[0]))}"></label>
      <label>目标员工姓名<input name="name" maxlength="64" required value="${esc(name.length<=64?name:x.name)}"></label></div>
      <label class="ocChoice"><input type="checkbox" name="skills" ${from?.skills?'checked':''} ${from?.skills?'':'disabled'}>同步两端已安装技能的启用范围</label>
      ${from?.skills?'':'<small>来源未上报技能明细，无法核对技能。</small>'}
      <p>保留头像、职责、班次、主管、状态与岗位策略。${move?'交接后停用来源档案，现有直属员工改向新档案汇报。':'原档案及直属员工保持不变。'}</p>
      <small>原任务、评价、费用及知识库授权归属不变。不会复制工作区、登录信息或原生会话。</small>
      <section id="sfTransferPreview" hidden aria-live="polite"></section></div>`,action,async f=>{
      if(!current()||!operationOnline())throw Error('登录或连接已变化');
      const spec={source:x.node,agent:x.agent,target:f.get('target'),member:f.get('member'),skills:f.has('skills'),move,
        staff:{identity:x.identity,revision:x.revision,name:f.get('name').trim()}};
      const raw=JSON.stringify(spec);
      if(preview?.raw!==raw){
        const {plan,revision}=await request('agent-transfers/preview',spec);
        if(!current()||!$('#sfTransfer'))return false;
        const el=$('#sfTransferPreview'),r=plan.profile;
        el.hidden=false;
        el.innerHTML=`<b>${esc(x.key)} → ${esc(plan.target+'/'+plan.member)}</b>
          <p>${esc(r.name)} · ${esc(plan.model)} · ${plan.skills?'同步技能 '+plan.names.length+' 项':'保留目标技能设置'}</p>
          <p>主管 · ${esc(r.supervisor||'未设置')}${move?' · 转交直属员工 '+r.reports+' 位':''}</p>
          ${r.reports?`<small>${r.reportKeys.map(esc).join('、')}${r.reports>20?' 等':''}</small>`:''}
          <small>目标创建后暂不接单。等待运维回执，再到「交接记录」确认。</small>`;
        preview={raw,requestId:crypto.randomUUID(),revision};
        $('#save').textContent='确认创建目标';
        el.scrollIntoView({block:'nearest'});return false;
      }
      await request('agent-transfers/start',{spec,requestId:preview.requestId,revision:preview.revision});
      if(current())location.hash='openclaw/moves';
      return '已提交创建，请核对交接记录';
    });
    $('#sfTransfer [name=target]').onchange=e=>{
      $('#sfTransfer [name=member]').value=suggest(targets.find(n=>n.id===e.target.value));
    };
    $('#sfTransfer').oninput=()=>{
      preview=null;$('#sfTransferPreview').hidden=true;$('#save').textContent=action;
    };
  }
  async function work(x,page=1){
    const {items,more,item,links=[]}=await read('work',{identity:x.identity,page});
    if(editor.open&&!$('#sfWork'))return;
    const v=item.stats;
    info('成果与评价 · '+x.key,`<div class="sfForm" id="sfWork"><small>近 30 天 · ${v?.attempts||0} 次领取，执行中 ${v?.running||0} 次。
      已知 ${v?.tokens||0} Token，含用量 ${v?.metered||0} 次，已计价 ${v?.priced||0} 次。平均已结束耗时 ${v?.duration==null?'—':(v.duration/1000).toFixed(1)+' 秒'}。</small>
      <p>可用技能 · ${esc(x.skills.join('、')||'暂无报告')}</p>
      ${links.length?`<section><b>档案交接 · 历史统计各自保留</b>${links.map(l=>{
        const other=member(l.origin===x.identity?l.destination:l.origin);
        return `<p>${l.moved?'迁移':'复制'} · ${esc(l.source)} → ${esc(l.target)} · ${when(l.at)}</p>
          ${other?`<button type="button" data-link="${other.identity}">查看 ${esc(other.name)} 的成果</button>`:''}`;
      }).join('')}</section>`:''}
      <b>全部已记录的执行</b>
      ${items.map((a,i)=>`<section><b>${outcomes[a.outcome]} · 第 ${a.attempt} 次</b>
        <small>${when(a.startedAt)} · ${a.tokens??'未知'} Token · ${cost(a.costUsd)}</small><p>${esc(a.excerpt)}</p>
        ${a.score?`<p>${a.score} 分 · ${esc(a.actor)} · ${esc(a.note)}</p>`:''}
        <div class="sfButtons"><button type="button" data-job="${i}">任务详情</button>${admin&&['failed','succeeded'].includes(a.outcome)?`<button type="button" data-rate="${i}">${a.score?'更新评价':'评价'}</button>`:''}</div></section>`).join('')||'<p>暂无记录。只统计启用档案功能后领取的任务。</p>'}
      <div class="sfButtons"><button type="button" id="sfEarlier" ${page===1?'disabled':''}>上一页</button>${page}<button type="button" id="sfLater" ${more?'':'disabled'}>下一页</button></div></div>`);
    $('#sfWork').onclick=e=>{
      const {job,rate,link}=e.target.dataset;
      if(link&&member(link))void work(member(link)).catch(report);
      if(job!==undefined){editor.close();void openScopedDetail(items[job].jobId,{fromQuick:true});}
      if(rate!==undefined){
        const a=items[rate];
        editorFor('人工评价 · '+x.key,`<p>${esc(a.excerpt||a.jobId)}</p>
          <label>评分<select name="score" required>${option('','请选择')+[5,4,3,2,1].map(v=>option(v,v+' 分',v===a.score)).join('')}</select></label>
          <label>评价<input name="note" maxlength="400" value="${esc(a.note||'')}"></label><small>每次尝试保留一份当前评价。保存后管理员与运维员可见。</small>`,
          '保存评价','rate',f=>({identity:x.identity,jobId:a.jobId,attempt:a.attempt,revision:a.revision||'initial',score:Number(f.get('score')),note:f.get('note').trim()}));
      }
    };
    $('#sfEarlier').onclick=()=>work(x,page-1).catch(report);
    $('#sfLater').onclick=()=>work(x,page+1).catch(report);
  }

  async function plans(){
    const {plans}=await read('options');
    if(editor.open&&!$('#sfPlans'))return;
    const states={waiting:'等待提交',sent:'已提交',verify:'核对清单',done:'已建档',failed:'创建失败',stopped:'已停止'};
    const groups=Map.groupBy?Map.groupBy(plans,r=>r.batch):plans.reduce((m,r)=>m.set(r.batch,[...(m.get(r.batch)||[]),r]),new Map());
    info('创建记录',`<div class="sfForm" id="sfPlans"><div class="sfButtons">进行中与最近批次<button id="sfSync" type="button">刷新记录</button></div>
      ${[...groups].map(([batch,list])=>`<section><b>${esc(list[0].actor)} · ${when(list[0].updated)}</b><small>${esc(batch)}</small>
        ${list.map(r=>`<p><a href="#nodes/${esc(r.node)}/commands">${esc(r.node+'/'+r.agent)}</a> · ${states[r.state]} ${esc(r.note||r.operationState||'')}</p>`).join('')}
        ${list.some(r=>r.state==='waiting')?`<button type="button" data-stop="${esc(batch)}">停止本批等待项</button>`:''}</section>`).join('')||'还没有批量创建记录'}</div>`);
    $('#sfSync').onclick=()=>plansView();
    $('#sfPlans').onclick=e=>{
      if(e.target.closest('a'))editor.close();
      const batch=e.target.dataset.stop;
      if(batch)editorFor('停止本批等待项',`<p>批次 ${esc(batch)}。仅停止尚未提交的创建操作。已提交的操作会继续执行。</p>`,'确认停止','stop',()=>({batch,confirmed:true}));
    };
  }
  const plansView=()=>plans().catch(report);
  async function batch(){
    const {nodes}=await read('options');
    if(editor.open)return;
    const departments=[...new Set(nodes.map(n=>n.department))];
    if(!nodes.length)return info('批量创建','暂无受管设备，请先在执行机上核对管理授权。');
    const roles=dept=>data.positions.filter(p=>p.department===dept);
    const title=(dept,id)=>roles(dept).find(p=>p.id===id)?.name||id||'未分配岗位';
    edit('批量创建 AI 员工',`<div class="sfForm"><label>部门<select id="sfDepartment" name="department">${departments.map(d=>option(d,d||'未分部门',d===$('#sfDept').value)).join('')}</select></label>
      <small>仅使用同部门空闲、已授权且上报正常的设备。自动分配会参考内存、CPU 和并发余量。切换部门会重置设备、岗位和模型。</small>
      <div id="sfRows"></div><button type="button" id="sfAdd">添加员工</button></div>`,'预览分配',async f=>{
      const department=f.get('department'),rows=f.getAll('agent').map((_,i)=>Object.fromEntries(
        ['agent','name','duties','node','role','model'].map(k=>[k,f.getAll(k)[i].trim()])));
      const spec={department,rows},{plan,revision}=await read('preview',spec);
      if(!editor.open||!$('#sfRows'))return false;
      editorFor('确认创建 · '+plan.length+' 位',`<p>${esc(department||'未分部门')}。将向以下执行机提交真实创建操作，同一台设备依次处理。创建后须核对工作区和接单状态。</p>
        ${plan.map(r=>`<section><b>${esc(r.name+' · '+r.node+'/'+r.agent)}</b><small>${esc(title(department,r.role)+' · '+(r.model||'默认模型'))}</small><p>${esc(r.duties)}</p></section>`).join('')}`,
        '确认创建','provision',()=>({spec,revision,confirmed:true}));
      return false;
    });
    const box=$('#sfRows'),dept=$('#sfDepartment'),add=$('#sfAdd');
    function fill(row){
      const list=nodes.filter(n=>n.department===dept.value);
      const device=row.querySelector('[name=node]'),models=row.querySelector('[name=model]');
      device.innerHTML=option('','自动分配')+list.map(n=>option(n.id,n.id+(n.online?'':' · 离线')+(n.create?'':' · 仅预授权 ID'))).join('');
      row.querySelector('[name=role]').innerHTML=option('','暂不分配')+roles(dept.value).map(p=>option(p.id,p.name+' · '+p.id)).join('');
      device.onchange=()=>{
        const selected=list.filter(n=>!device.value||n.id===device.value);
        const available=[...new Set(selected.flatMap(n=>n.models))];
        models.innerHTML=option('','设备默认')+available.map(m=>option(m,m)).join('');
        row.querySelector('small').textContent=selected.some(n=>n.create)?'将按本机授权核验 ID':'预授权 ID · '+([...new Set(selected.flatMap(n=>n.allowed))].join('、')||'无');
      };
      device.onchange();
    }
    dept.onchange=()=>[...box.children].forEach(fill);
    function count(){
      add.disabled=box.children.length>=30;
      [...box.children].forEach((r,i)=>{r.querySelector('b').textContent='员工 '+(i+1);r.querySelector('button').disabled=box.children.length===1;});
    }
    add.onclick=()=>{
      if(box.children.length>=30)return;
      const row=document.createElement('section');
      row.innerHTML=`<div class="sfRow"><b></b><button type="button">移除</button></div>
        <label>设备<select name="node"></select></label><small></small>
        <div class="sfPair"><label>新智能体 ID<input name="agent" placeholder="research" required pattern="[a-z][a-z0-9_\\-]*" maxlength="64"></label>
        <label>平台姓名<input name="name" required maxlength="64"></label></div>
        <label>岗位<select name="role"></select></label><label>模型<select name="model"></select></label>
        <label>职责<input name="duties" maxlength="480"></label>`;
      row.querySelector('button').onclick=()=>{row.remove();count();};
      box.append(row);fill(row);count();
    };
    add.click();
  }
  function report(e){if(current())error.textContent=e.message;}
  root.onclick=e=>{
    const control=e.target.closest('[data-sf]');
    if(!control||!current())return;
    const {sf,key}=control.dataset,x=member(key);
    if(sf==='reload')void load();
    if(sf==='prev'||sf==='next'){index+=sf==='prev'?-1:1;draw();root.scrollIntoView();}
    if(x&&admin&&['move','copy'].includes(sf))handoff(x,sf==='move');
    if(x&&sf==='edit')profile(x);
    if(x&&sf==='work')void work(x).catch(report);
    if(sf==='plans')void plansView();
    if(sf==='batch')void batch().catch(report);
  };
  $('#sfFilters').oninput=()=>{if(data){index=1;draw();}};
  root.refreshStaff=()=>{if(!editor.open&&Date.now()>=next)void load();};
  void load();
}
