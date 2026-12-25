'use strict';
function renderElastic(panel){
  if(panel.refreshElastic)return panel.refreshElastic();
  if(pool.demo){panel.innerHTML='<p class="panel">请连接正式调度端查看动态并发。</p>';return;}
  const token=activeToken,actor=pool.user.id;
  const current=()=>panel.isConnected&&location.hash==='#management/elastic'&&canOpen('management')&&
    activeToken===token&&sessionStorage.getItem(tokenKey)===token&&actor===pool.user.id;
  const live=()=>current()&&operationOnline();
  let data,next=0,loading=false,error='';
  const label=id=>agentWithId(findNode(id)?.name,id);
  const el=id=>panel.querySelector('#ea'+id);
  const kinds={office:'通用办公',browser:'浏览器',analysis:'数据分析',build:'软件编译',model:'本地推理',desktop:'独占桌面'};
  panel.innerHTML=`<section class="panel dcSection" id="eaView">
    <div class="dcLine"><h2>动态并发与资源画像</h2><div class="dcActions">
      <a href="#management/dispatch">调度策略</a><button id="eaRefresh">${icon('refresh')} 刷新资源</button></div></div>
    <p>默认关闭。仅在设备、管理员和资源池允许的上限内调整新派单，保留正在执行的任务。</p>
    <div class="dcLine"><label>查找设备<input type="search" id="eaSearch" placeholder="输入名称或设备 ID"></label>
      <p id="eaStatus" role="status"></p></div>
    <p id="eaEstimate"></p><div id="eaRoles"></div>
    <div id="eaList"></div>
    <p>近 7 天的负载按设备采样。同一时间多项任务可能共享同一份整机读数。空余位置按当前可用设备与智能体上限估算，实际还取决于岗位、技能和部门。</p>
  </section>`;
  function draw(){
    if(!current())return;
    el('Refresh').disabled=loading||!live();
    el('Status').textContent=!live()?'已离线，已停止变更。':error||(loading?'正在核对设备…':
      data.items.length+' 台设备 · '+data.active+' 项运行中 · 预计空余 '+data.free+' 个位置');
    if(!data)return;
    el('Estimate').textContent=data.hourly==null?'过去 7 天成功执行 '+data.samples+' 次，满 20 次后估算空余吞吐量。':
      '按近 7 天 '+data.samples+' 次成功执行的平均耗时估算，空余位置连续满载约可增加 '+data.hourly+' 次 / 小时。未计入模型配额、重试或岗位限制。';
    update(el('Roles'),data.roles.length?'<h3>排队岗位 · 最多列 50 项</h3>'+data.roles.map(r=>
      '<p>'+esc(r.role)+' · 等待 '+r.waiting+' 项 · '+(r.devices?r.devices+' 台设备有空余位置':'暂无空余设备，请核查岗位配置')+'</p>').join(''):'');
    const q=el('Search').value.toLowerCase().trim();
    const list=data.items.filter(r=>label(r.node).toLowerCase().includes(q));
    update(el('List'),list.map(r=>{
      const n=findNode(r.node),s=r.policy,h=r.host;
      const hint=!n?.online?'设备离线':n.maintenance?'正在维护':n.paused?'已暂停':r.guidance;
      return `<article class="suRow">
        <div><a href="#nodes/${esc(r.node)}">${esc(label(r.node))}</a><small>${esc(hint)}</small></div>
        <div>运行 ${r.active} / ${r.slots} · 上限 ${r.max}
          <small>${s.enabled?'自动 '+s.min+' – '+s.max+' · '+esc(r.reason):'使用现有调度策略'}</small></div>
        <div>${h?'平均 CPU '+h.cpu+'% · 内存 '+h.memory+'%':'暂无资源采样'}
          <small>${h?'峰值并发 '+h.peak+' · '+h.hot+' / '+h.samples+' 次达到阈值':'开启后每 15 秒采样一次'}</small></div>
        <div class="dcActions"><button data-ea-info="${esc(r.node)}">资源画像</button>
          <button data-ea-edit="${esc(r.node)}" ${!r.editable||!live()||loading||error?'disabled':''}>配置</button></div>
        </article>`;
    }).join('')||'<p>没有符合条件的设备。</p>');
  }
  async function load(){
    if(!live()||loading)return draw();
    loading=true;error='';draw();
    try{data=await request('elastic');}catch{error='读取失败，请刷新后重试。';}
    finally{loading=false;next=Date.now()+15000;draw();}
  }
  function details(r){
    info('近 7 天资源画像 · '+label(r.node),`<div class="dcDialog">
      <p>按设备和智能体分别统计已结束的执行尝试。采样只记录当时整机负载，不能相加估算单个进程用量。</p>
      ${r.agents.map(a=>`<section><h3>${esc(agentWithId(a.name,a.id))}</h3>
        <p>${a.attempts?'成功 '+a.success+' / '+a.attempts+' · 平均耗时 '+(a.meanMs/1000).toFixed(1)+' 秒':'尚无已结束的任务'}</p>
        ${a.samples.map(s=>`<p>${kinds[s.kind]} · ${s.samples} 次采样 · CPU ${s.cpu}% · 内存 ${s.memory}% · 最高并发 ${s.peak}</p>`).join('')||'<p>暂无运行时采样</p>'}
        </section>`).join('')||'<p>暂无智能体清单</p>'}</div>`);
  }
  function configure(r){
    if(!live()||!r.editable||loading||error)return;
    const s=r.policy;
    const fields={min:['最低并发',1,r.max],base:['初始并发',1,r.max],max:['最高并发',1,r.max],
      browser:['浏览器任务上限',1,r.max],cpu:['CPU 目标（%）',30,95],memory:['内存暂停线（%）',50,98]};
    edit('动态并发 · '+label(r.node),`<div class="dcDialog" id="eaForm">
      <label><input type="checkbox" name="enabled" ${s.enabled?'checked':''}> 启用动态并发及任务类型限制</label>
      <p>当前允许上限 ${r.max}。持续满载且资源充足时逐级增加，CPU 连续达到目标时降低，内存达到暂停线后停止新派单。</p>
      <div class="eaGrid">${Object.entries(fields).map(([key,[name,min,max]])=>`<label>${name}
        <input type="number" inputmode="numeric" name="${key}" required min="${min}" max="${max}" value="${Math.min(s[key],max)}"></label>`).join('')}</div>
      <h3>按本机智能体选择任务类型</h3><p>浏览器任务共享上限，独占桌面任务与其他桌面操作互斥。其他类型用于分类统计。</p>
      <div class="eaGrid">${r.agents.map((a,i)=>{
        const selected=s.profiles.find(x=>x.agent===a.id)?.kind??'office';
        return `<label>${esc(agentWithId(a.name,a.id))}<select name="kind${i}">${Object.entries(kinds).map(([key,text])=>
          `<option value="${key}" ${key===selected?'selected':''}>${text}</option>`).join('')}</select></label>`;
      }).join('')}</div></div>`,'核对并保存',async form=>{
      if(!live())throw Error('连接已变化，请重新核对');
      const values=Object.fromEntries(Object.keys(fields).map(k=>[k,Number(form.get(k))]));
      if(values.min>values.base||values.base>values.max||values.browser>values.max)
        throw Error('请按最低、初始、最高的顺序设置，浏览器上限不能超过最高并发。');
      const policy={...values,enabled:form.has('enabled'),profiles:r.agents.map((a,i)=>
        ({agent:a.id,kind:form.get('kind'+i)})).filter(x=>x.kind!=='office')};
      if(!confirm(label(r.node)+' · '+(policy.enabled?'启用动态并发 '+policy.min+' 至 '+policy.max+'，初始 '+policy.base:'关闭动态并发和类型限制')+'？'))return false;
      const {node,fingerprint,revision}=r;
      if(!live())throw Error('连接已变化，请重新核对');
      await request('elastic',{node,fingerprint,revision,policy});
      await load();return '已更新动态并发策略。';
    });
  }
  el('Search').oninput=draw;
  el('Refresh').onclick=load;
  el('List').onclick=event=>{
    const b=event.target.closest('button');if(!b)return;
    const r=data?.items.find(x=>x.node===(b.dataset.eaInfo||b.dataset.eaEdit));
    if(r)b.dataset.eaInfo?details(r):configure(r);
  };
  panel.refreshElastic=()=>Date.now()>=next?load():draw();
  load();
}
