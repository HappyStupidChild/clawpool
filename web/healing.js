'use strict';

function renderHealing(panel){
  if(panel.refreshHealing)return panel.refreshHealing();
  const owner=pool.user.id,token=activeToken;
  const current=()=>panel.isConnected&&canOpen('management')&&owner===pool.user.id&&token===activeToken&&
    sessionStorage.getItem(tokenKey)===token&&location.hash.split('/')[1]==='healing';
  const live=()=>current()&&operationOnline();
  const names={interval:'探测间隔（秒）',failures:'连续异常次数',cooldown:'重启冷却（秒）',attempts:'每小时重启上限',
    memory:'内存保护线（%）',disk:'可用磁盘下限（GiB）',cpu:'CPU 降载线（%）',retain:'降载后保留并发（%）'};
  const flags={enabled:'启用设备保护',restart:'允许在本机管理授权内重启 Gateway',quarantine:'重启次数耗尽后隔离，健康恢复后解除',notify:'在控制台显示策略告警'};
  const label=id=>agentWithId(findNode(id)?.name,id);
  let data,error='',busy=false,next=0;
  const selected=new Map();
  const identity=r=>JSON.stringify([r.node,r.revision,r.fingerprint]);
  const el=id=>panel.querySelector('#heal'+id);
  panel.innerHTML=`<section class="panel dcSection" id="healView">
    <div class="dcLine"><h2>自愈策略</h2><button id="healRefresh">${icon('refresh')} 刷新策略</button></div>
    <p>默认关闭。保护只影响新派单。自动重启须单独开启，设备必须先有健康记录，且任务、运维和结果补传均已排空。</p>
    <div class="dcLine"><label>筛选设备<input type="search" id="healSearch" placeholder="设备名或节点 ID"></label>
      <button type="button" class="primary" id="healEdit" disabled>配置所选设备</button></div>
    <p id="healStatus" role="status"></p><div id="healList"></div>
    <div class="dcActions"><a href="#management/verification">集群核验</a>
      <a href="#management/dispatch">调度策略</a><a href="#management/notifications">离线通知</a>
      <a href="#certificates">证书管理</a></div></section>`;
  function draw(){
    if(!current())return;
    const query=el('Search').value.trim().toLowerCase();
    const items=data?.items||[];
    for(const [id,key] of selected){
      const r=items.find(x=>x.node===id);
      if(!r||identity(r)!==key)selected.delete(id);
    }
    el('Refresh').disabled=busy||!live();
    el('Edit').disabled=!selected.size||busy||!live()||!!error;
    el('Edit').textContent='配置所选设备 · '+selected.size;
    el('Status').textContent=!live()?'连接中断，已停止变更。':error||(busy?'正在读取策略…':
      items.filter(r=>r.policy.enabled).length+' 台已启用 · '+items.filter(r=>r.hold).length+' 台隔离 · 最多同时选择 50 台');
    const rows=items.filter(r=>[label(r.node),r.node].join(' ').toLowerCase().includes(query));
    update(el('List'),rows.map(r=>{
      const n=findNode(r.node),s=r.policy;
      const state=!n?.online?'设备离线':!s.enabled?'未启用':r.hold||r.alert||'保护中';
      const level=r.alert||r.hold?'attention':s.enabled&&n?.online?'matched':'idle';
      const subtitle=s.enabled?'连续异常 '+r.failed+' / '+s.failures+' · 近一小时重启 '+r.attempts+' / '+s.attempts:'尚未启用此设备的自动保护';
      return `<article class="dcFleetRow">
        <div><label><input type="checkbox" data-heal-pick="${esc(r.node)}" ${selected.has(r.node)?'checked':''} ${!live()||!n?'disabled':''}>
          ${esc(label(r.node))}</label><small>${n?.online?'在线':'离线'} · ${r.supported?'支持受控重启':'仅支持调度保护'}</small></div>
        <div><span class="dcFlag" data-level="${level}">${esc(state)}</span></div>
        <div>${esc(subtitle)}<small>${s.restart?'允许受控重启':'不自动重启'}${s.enabled?' · 间隔 '+s.interval+' 秒':''}</small></div>
        <div class="dcActions"><button data-heal-log="${esc(r.node)}">诊断</button>
          <button data-heal-one="${esc(r.node)}" ${!live()||busy||error?'disabled':''}>配置</button></div></article>`;
    }).join('')||(busy?'':'<p>暂无符合条件的设备。</p>'));
  }
  async function load(){
    if(!live()||busy)return;
    busy=true;error='';draw();
    try{
      const result=await request('healing');
      if(!current())return;
      data=result;
    }catch{error='无法读取自愈策略。请核对连接和管理员权限。';}
    finally{next=Date.now()+15000;busy=false;draw();}
  }
  function history(r){
    const n=findNode(r.node);
    info('自愈诊断 · '+label(r.node),`<div class="dcDialog"><p>${esc(r.hold||r.alert||(r.policy.enabled?'暂无策略告警':'暂未启用保护'))}</p>
      <p>Gateway ${n?.online?n.machine?.gateway?'健康':'未通过检查':'待上线'} · 已有健康记录 ${r.verified?'是':'否'} · 连续异常 ${r.failed} 次</p>
      <p>近一小时重启 ${r.attempts} 次。冷却截止 ${r.nextAttempt?date(r.nextAttempt):'暂无'}。结果不明时请先核对运维记录。</p>
      <div class="dcActions"><a href="#nodes/${esc(r.node)}/commands">查看运维记录</a>
        <a href="#nodes/${esc(r.node)}/backups">核对配置备份</a></div>
      <h3>最近记录</h3>${r.events.map(e=>`<p>${date(e.at)} · ${esc(e.kind)}
        ${e.report.cpu!=null?`<br>CPU ${e.report.cpu}% · 内存 ${e.report.memory}% · 磁盘可用 ${formatDisk(e.report.diskGB)}`:''}
        ${e.report.actor?' · '+esc(e.report.actor):''}${e.operation?'<br>操作号 '+esc(e.operation):''}</p>`).join('')||'<p>暂无记录</p>'}</div>`);
  }
  function configure(rows){
    if(!live()||error||busy||!rows.length||rows.length>50)return;
    const s=rows[0].policy,allow=rows.every(r=>r.supported);
    const title=rows.map(r=>esc(label(r.node))).join('、');
    const targets=rows.map(({node,revision,fingerprint})=>({node,revision,fingerprint}));
    edit('配置自愈策略',`<div class="dcDialog" id="healForm"><p>设备 · ${title}</p>
      ${rows.length>1?'<p class="notice">以首台设备为初值，确认后将统一替换全部所选设备的策略。</p>':''}
      ${Object.entries(flags).map(([key,name])=>`<label class="healFlag"><input type="checkbox" name="${key}" ${s[key]?'checked':''} ${key==='restart'&&!allow?'disabled':''}>${name}</label>`).join('')}
      ${allow?'':'<p>缺少受限管理授权或新版 Worker 时，无法开启自动重启。</p>'}
      <div class="healGrid">${Object.entries(names).map(([key,name])=>{
        const [min,max]=data.bounds[key];
        return `<label>${name}<input type="number" required min="${min}" max="${max}" step="1" name="${key}" value="${s[key]}"></label>`;
      }).join('')}</div><p>磁盘或内存触发保护后停止新派单，连续两次正常才解除。重启受一小时累计上限约束，修改策略不会清零。</p>
      <p>保护不会解除人工暂停。已下发的命令需要先核对结果。</p></div>`,'核对并保存',async form=>{
      if(!live())throw Error('请恢复连接重新核对。');
      const policy=Object.fromEntries(Object.keys(names).map(k=>[k,Number(form.get(k))]));
      for(const k in flags)policy[k]=form.has(k);
      if(!policy.enabled)policy.restart=false;
      if(policy.restart&&!allow)throw Error('当前设备不支持受控重启。');
      if(!confirm((policy.enabled?'启用保护':'停用保护')+' · '+(policy.restart?'允许自动重启 Gateway':'不自动重启')+'\n'+rows.map(r=>label(r.node)).join('、')))return false;
      if(!live())throw Error('连接已变化，请重新核对。');
      await request('healing',{targets,policy});
      selected.clear();await load();
      return '已更新 '+rows.length+' 台设备的自愈策略。';
    });
    const enabled=$('#healForm [name=enabled]'),restart=$('#healForm [name=restart]');
    enabled.onchange=()=>{restart.disabled=!allow||!enabled.checked;if(restart.disabled)restart.checked=false;};
    enabled.onchange();
  }
  el('Search').oninput=draw;
  el('Refresh').onclick=load;
  el('Edit').onclick=()=>configure(data.items.filter(r=>selected.get(r.node)===identity(r)));
  el('List').onchange=e=>{
    const id=e.target.dataset.healPick,row=data?.items.find(r=>r.node===id);
    if(!row)return;
    if(e.target.checked&&selected.size>=50){e.target.checked=false;return toast('最多选择 50 台设备。');}
    if(e.target.checked)selected.set(id,identity(row));else selected.delete(id);
    draw();
  };
  el('List').onclick=e=>{
    const b=e.target.closest('button');
    if(!b||b.disabled)return;
    const row=data.items.find(r=>r.node===(b.dataset.healLog||b.dataset.healOne));
    if(row&&current())b.dataset.healLog?history(row):configure([row]);
  };
  panel.refreshHealing=()=>{if(!busy&&!editor.open&&Date.now()>=next)load();draw();};
  panel.refreshHealing();
}
