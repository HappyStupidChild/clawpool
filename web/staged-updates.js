'use strict';

function renderStages(panel){
  if(panel.syncPlans)return panel.syncPlans();
  const token=activeToken,actor=pool.user.id;
  const current=()=>panel.isConnected&&isAdmin()&&pool.user.id===actor&&activeToken===token&&
    location.hash.split('/')[1]==='rollouts'&&sessionStorage.getItem(tokenKey)===token;
  if(pool.demo){panel.innerHTML='<p>分阶段升级需要连接正式调度端。</p>';return;}
  const el=id=>panel.querySelector('#su'+id);
  const labels={applying:'逐组升级中',observing:'健康观察中',stopped:'已停止',done:'已完成'};
  const type=kind=>kind==='upgrade'?'OpenClaw':'Worker';
  const label=id=>agentWithId(findNode(id)?.name,id);
  let data,offset=0,busy=false,next=0,error=false;
  const live=()=>current()&&operationOnline()&&!busy&&!error;
  panel.innerHTML=`<div id="suView">
    <section class="panel dcSection"><div class="dcLine"><h2>分阶段升级</h2>
      <div class="dcActions"><a href="#management/versions">版本与升级</a>
      <button id="suRefresh">${icon('refresh')} 刷新</button><button id="suNew" class="primary" disabled>新建计划</button></div></div>
      <p>首台试点通过观察后再进入下一阶段。每组最多 3 台，等当前组核验完成后才开始下一组。</p>
      <p id="suStatus" role="status"></p>
      <div id="suPlans"></div><div class="dcLine" id="suPages"><button id="suPrev">上一页</button><button id="suNext">下一页</button></div></section>
    <section class="panel dcSection"><div class="dcLine"><h2>软件清单</h2><a href="#management/services">服务体检</a></div>
      <p id="suRuntime"></p><p>执行机上报 Node.js 运行版本，以及标准应用目录中的 RustDesk 和 Docker Desktop 版本。旧版、未安装或未能读取时显示未报告。技能版本取自 OpenClaw 清单。</p>
      <label>筛选设备<input type="search" id="suSearch" placeholder="设备名称或 ID"></label>
      <div id="suMachines"></div></section></div>`;
  function machines(){
    const query=el('Search').value.toLowerCase().trim();
    update(el('Machines'),(data?.machines||[]).filter(m=>label(m.id).toLowerCase().includes(query)).map(m=>{
      const n=findNode(m.id),s=n?.machine?.software,skills=n?.machine?.skills||[];
      return `<article class="suRow"><div><a href="#nodes/${esc(m.id)}">${esc(label(m.id))}</a>
        <small>${esc(m.blocked||(m.worker||m.openclaw.length?'有可选升级':'暂无可选升级'))}</small></div>
        <div>Worker · ${esc(n?.workerVersion||'未报告')}<small>OpenClaw · ${esc(n?.machine?.version||'未报告')}</small></div>
        <div>Node.js · ${esc(s?.node||'未报告')}<small>RustDesk · ${esc(s?.rustdesk||'未报告')}</small>
        <small>Docker Desktop · ${esc(s?.dockerDesktop||'未报告')}</small></div>
        <div class="dcActions"><button data-su-skills="${esc(m.id)}">技能 · ${skills.length}</button>
        <a href="#nodes/${esc(m.id)}/commands">运维记录</a></div></article>`;
    }).join('')||'<p>没有符合条件的设备。</p>');
  }
  function draw(){
    if(!data||!current())return;
    el('Runtime').textContent='调度端 '+pool.controllerVersion+' · Node.js '+data.runtime+
      ' · 已验签 Worker '+(data.worker?.version||'待核验');
    const rows=data.items;
    el('Status').textContent='共 '+data.total+' 个计划 · 当前第 '+(offset/10+1)+' 页';
    el('Pages').hidden=data.total<=10;
    el('Prev').disabled=!offset;
    el('Next').disabled=offset+rows.length>=data.total;
    update(el('Plans'),rows.map(r=>{
      const s=r.spec,stats=r.stats,observing=r.state==='observing';
      const decision=r.reason||(observing?'观察至 '+date(r.untilAt):r.state==='done'?'已通过全部观察阶段':'等待设备升级回执和运行核验');
      const open=['applying','observing'].includes(r.state);
      return `<article class="suRow"><div><b>${type(s.kind)} · ${esc(s.version)}</b>
        <small>${date(r.createdAt)} · ${esc(r.actor)}</small></div>
        <div><span class="dcFlag" data-level="${r.state==='stopped'?'attention':r.state==='done'?'matched':'idle'}">${labels[r.state]}</span>
          <small>阶段 ${r.phase+1} / ${s.phases.length} · 已核验 ${r.targets.filter(t=>t.verified!=null).length} / ${r.targets.length}</small></div>
        <div>${esc(decision)}<small>${stats.total?'任务成功 '+stats.successes+' / '+stats.total:'暂无升级后任务样本'}</small></div>
        <div class="dcActions"><button data-su-info="${r.id}">详情</button>
          ${open?`<button data-su-stop="${r.id}">停止</button>`:''}</div></article>`;
    }).join('')||'<p>暂无发布计划。</p>');
    machines();
  }
  async function load(at=offset){
    if(!current()||busy)return;
    busy=true;error=false;el('New').disabled=true;el('Refresh').disabled=true;
    try{
      if(!operationOnline())throw Error();
      const result=await request('rollouts/list',{offset:at});
      if(!current())return;
      offset=at;data=result;draw();
    }catch{
      error=true;
      if(current())el('Status').textContent='计划读取失败，请检查管理员身份和连接。以下内容可能已过期。';
    }finally{
      busy=false;next=Date.now()+10000;
      if(current()){el('Refresh').disabled=false;el('New').disabled=!live();}
    }
  }
  function details(r){
    const s=r.spec;
    info('发布计划明细',`<div class="dcDialog"><b>${type(s.kind)} · ${esc(s.version)} · ${labels[r.state]}</b>
      <p>计划号 · ${esc(r.id)}</p><p>CPU 达到 ${s.cpu}%、内存达到 ${s.memory}% 或有样本且成功率低于 ${s.minSuccess}% 时停止。</p>
      <p>核验设备、网关、智能体、模型与可用技能，检查结果补传。未采集任务时不计算成功率。</p>
      ${r.reason?'<p class="notice">'+esc(r.reason)+'</p>':''}
      ${s.phases.map((x,i)=>`<h3>第 ${i+1} 阶段 · ${x.count} 台 · 观察 ${x.minutes} 分钟</h3>
        ${r.targets.filter(t=>t.phase===i).map(t=>`<div class="suStep"><b>${esc(label(t.node))}</b>
          <p>${esc(t.beforeVersion)} → ${esc(s.version)} · ${t.verified!=null?'已核验':commandStates[t.status]||'尚未安排'}</p>
          ${t.operation?`<p>操作号 · ${esc(t.operation)}</p><button type="button" data-su-batch="${t.batch}">查看批次</button>`:''}</div>`).join('')}`).join('')}
      <p>停止计划不撤销已发出的升级。Worker 试运行失败可按原机制回退，其他失败请核对设备和运维回执。</p></div>`);
    for(const b of document.querySelectorAll('#fields [data-su-batch]'))b.onclick=()=>{
      if(current()){editor.close();openOperationBatch(b.dataset.suBatch);}
    };
  }
  function setup(){
    if(!live())return;
    const targets=new Map();
    for(const m of data.machines){
      if(m.worker)targets.set('worker.update/'+data.worker.version,true);
      for(const v of m.openclaw)targets.set('upgrade/'+v,true);
    }
    if(!targets.size)return info('暂无可选升级','<p>请先在「版本与升级」核验官方目标版本，确认设备在线、授权、网关和结果补传状态。</p>');
    const requestId=crypto.randomUUID();
    let selected=[],schedule=[],preview;
    edit('新建分阶段升级计划',`<div class="dcDialog" id="suEdit">
      <label>软件与目标版本<select id="suTarget">${[...targets.keys()].map(k=>{
        const [kind,v]=k.split('/');return option(k,type(kind)+' · '+v);}).join('')}</select></label>
      <p>按勾选顺序升级，首台作为试点。最多选择 200 台。</p>
      <div id="suChoose"></div><p id="suSelection"></p>
      <div id="suSchedule"></div>
      <h3>停止条件</h3><div class="suLimits">
        <label>CPU 上限 %<input name="cpu" type="number" min="50" max="100" required value="95"></label>
        <label>内存上限 %<input name="memory" type="number" min="50" max="100" required value="92"></label>
        <label>最低成功率 %<input name="minSuccess" type="number" min="1" max="100" required value="95"></label></div>
      <p>监测中断超过 60 秒、设备健康异常、配置变化、补传积压或签名包变化时停止后续升级。没有任务样本时跳过成功率判断。</p>
      <p id="suReport" role="status"></p></div>`,'核对影响',async form=>{
        if(!live())throw Error('连接已变化，请刷新');
        const [kind,version]=$('#suTarget').value.split('/');
        if(!selected.length)throw Error('请先选择设备');
        const phases=schedule.map((x,i)=>({count:Number(form.get('count'+i)),minutes:Number(form.get('minutes'+i))}));
        const spec={kind,version,nodes:[...selected],phases,cpu:Number(form.get('cpu')),memory:Number(form.get('memory')),minSuccess:Number(form.get('minSuccess'))};
        if(phases.reduce((a,x)=>a+x.count,0)!==selected.length)throw Error('各阶段数量合计必须与已选设备数一致');
        const raw=JSON.stringify(spec);
        if(!preview||preview.raw!==raw){
          const result=await request('rollouts/preview',spec);
          if(!live()||!$('#suReport'))return false;
          preview={raw,revision:result.revision};
          $('#suReport').innerHTML='<b>核对通过 · '+selected.length+' 台</b>'+phases.map((x,i)=>
            '<p>第 '+(i+1)+' 阶段 · '+x.minutes+' 分钟 · '+result.targets.filter(t=>t.phase===i).map(t=>esc(label(t.node))).join('、')+'</p>').join('');
          $('#save').textContent='确认开始升级';
          $('#suReport').scrollIntoView({block:'center'});
          return false;
        }
        if(!confirm('开始 '+type(kind)+' '+version+' 分阶段升级？\n首台 '+label(selected[0])+' · 合计 '+selected.length+' 台。已发出的升级无法撤销。'))return false;
        if(!live())throw Error('请重新核对连接');
        await request('rollouts/create',{spec,requestId,revision:preview.revision});
        await load(0);return '已创建发布计划';
      });
    const invalidate=()=>{preview=null;$('#save').textContent='核对影响';$('#suReport').replaceChildren();};
    const recalc=()=>{
      invalidate();schedule=[];
      let left=selected.length;
      for(const [capacity,minutes] of [[1,30],[5,60],[20,120],[200,30]]){
        if(!left)break;
        const count=Math.min(left,capacity);
        schedule.push({count,minutes});left-=count;
      }
      $('#suSelection').textContent=selected.length?'已选 '+selected.length+' 台 · 试点 '+label(selected[0]):'请选择试点机';
      $('#suSchedule').innerHTML=schedule.map((x,i)=>`<div class="pair">
        <label>第 ${i+1} 阶段 · 台数<input required type="number" name="count${i}" value="${x.count}" min="1" max="200" ${i?'':'readonly'}></label>
        <label>观察分钟<input required type="number" name="minutes${i}" value="${x.minutes}" min="1" max="1440"></label></div>`).join('');
    };
    const options=()=>{
      const [kind,v]=$('#suTarget').value.split('/');
      selected=[];
      $('#suChoose').innerHTML=data.machines.filter(m=>kind==='worker.update'?m.worker:m.openclaw.includes(v))
        .map(m=>`<label class="tick"><input type="checkbox" value="${esc(m.id)}">${esc(label(m.id))}</label>`).join('');
      recalc();
    };
    $('#suChoose').onchange=e=>{
      const b=e.target;
      if(b.checked&&selected.length>=200){b.checked=false;return toast('最多选择 200 台。');}
      selected=b.checked?[...selected,b.value]:selected.filter(id=>id!==b.value);
      recalc();
    };
    $('#suEdit').oninput=invalidate;
    $('#suTarget').onchange=options;
    options();
  }
  el('View').onclick=async e=>{
    const button=e.target.closest('button');if(!button||!data||!current())return;
    const {suSkills,suStop,suInfo}=button.dataset;
    if(suSkills){
      const skills=findNode(suSkills)?.machine?.skills||[];
      info('技能版本 · '+label(suSkills),'<div class="dcDialog">'+(skills.map(s=>'<p>'+esc(s.name)+' · '+esc(s.version||'未报告版本')+' · '+(s.enabled?'启用':'停用')+'</p>').join('')||'<p>暂无技能报告</p>')+'</div>');return;
    }
    const plan=data.items.find(x=>x.id===(suStop||suInfo));
    if(suInfo&&plan)return details(plan);
    if(suStop&&plan&&live()&&confirm('停止 '+type(plan.spec.kind)+' '+plan.spec.version+' 的后续升级？已下发操作会继续核对。')&&live()){
      busy=true;
      try{await request('rollouts/stop',{id:plan.id});}
      catch{toast('未确认停止结果，请刷新核对。');}
      finally{busy=false;await load();}
    }
  };
  el('Search').oninput=machines;
  el('Prev').onclick=()=>load(Math.max(0,offset-10));
  el('Next').onclick=()=>load(offset+10);
  el('New').onclick=setup;el('Refresh').onclick=()=>load();
  panel.syncPlans=()=>{if(!busy&&!editor.open&&Date.now()>=next)load();};
  load();
}
