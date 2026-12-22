'use strict';

// Keep drafts on the mounted panel only. A late GET or POST cannot populate
// another route, another panel, or a new administrator's session.
const renderManagedServices=(()=>{
  const sessions=new WeakMap();
  const names={pool:'调度器',edge:'执行机入口',worker:'本机 Worker',openclaw:'本机 OpenClaw',
    redis:'Redis / BullMQ',temporal:'Temporal',remote:'远程桌面',monitor:'监控',
    gateway:'模型网关',paperclip:'Paperclip'};
  const groups=Object.keys(names);
  const projects={'clawpool':'调度器','clawpool-worker-lan':'执行机入口',
    'clawpool-connectors':'任务队列','clawpool-monitor':'监控','clawpool-gateway':'模型网关',
    'clawpool-remote':'远程桌面'};
  const labels={ok:'正常',warn:'需注意',error:'异常',unknown:'待确认'};
  const status={running:'运行中',paused:'已暂停',created:'已创建',restarting:'重启中',exited:'已退出',
    dead:'异常退出',removing:'移除中',missing:'未发现',unknown:'待确认'};
  const health={healthy:'健康',unhealthy:'不健康',starting:'检查中',none:'未设探针',unknown:'待确认'};
  const restart={always:'始终', 'unless-stopped':'除手动停止外','on-failure':'仅失败时',no:'不自动重启',unknown:'待确认'};
  // Use the same probe requirements as dockerSummary in lib/service-policy.
  function containerTone(row){
    if(['unknown','missing'].includes(row.status))return row.required?'error':'unknown';
    if(row.status!=='running'||row.health==='unhealthy')return 'error';
    if(row.health==='unknown'||row.health==='none'&&['pool','db','redis'].includes(row.id))return 'unknown';
    if(row.health==='starting'||!['always','unless-stopped'].includes(row.restart))return 'warn';
    return 'ok';
  }
  const badge=(state,text)=>`<span class="msBadge" data-state="${state}">${esc(text)}</span>`;
  const equal=(values,ids)=>values.size===ids.length&&ids.every(id=>values.has(id));
  const goodReport=data=>Number.isSafeInteger(data?.revision)&&[data.required,data.locked,data.containers,data.checks].every(Array.isArray)
    &&typeof data.available==='boolean'&&typeof data.stale==='boolean'&&
    data.checks.length===12&&data.containers.length===10&&data.locked.includes('pool')&&
    data.locked.every(id=>data.required.includes(id))&&new Set(data.containers.map(c=>c?.id)).size===data.containers.length&&
    data.containers.every(c=>Object.hasOwn(names,c?.group)&&c.required===data.required.includes(c.group)&&Object.hasOwn(projects,c.project)&&
      Object.hasOwn(status,c.status)&&Object.hasOwn(health,c.health)&&Object.hasOwn(restart,c.restart))&&
    [...data.required,...data.locked].every(id=>Object.hasOwn(names,id))&&
    [...groups,'startup','docker'].every(id=>data.checks.some(c=>c.id===id&&Object.hasOwn(labels,c.state)&&
      c.required===(id==='startup'||id==='docker'||data.required.includes(id))));
  function mount(root){
    const actor=pool.user.id,token=activeToken;
    root.innerHTML=`<div id="msServices">
      <section class="panel msBox" aria-labelledby="msTitle">
        <div class="msHead"><h2 id="msTitle">${icon('events')}调度端体检</h2>
          <button id="msRead" type="button">${icon('refresh')}刷新报告</button></div>
        <div id="msSummary" role="status">正在读取调度端报告…</div>
        <div id="msCounters"></div>
        <div id="msHost"></div>
      </section>
      <section class="panel msBox" aria-labelledby="msScope">
        <div class="msHead"><h2 id="msScope">必需服务</h2><span id="msOrigin"></span></div>
        <p>勾选影响日常运行的服务。保存后，只有必需项计入体检汇总。更改范围不会启动、停止或安装服务。</p>
        <div id="msGroups">${groups.map(id=>`<label data-service="${id}">
          <input type="checkbox" disabled value="${id}" aria-label="${names[id]}">
          <span class="msBody"><span class="msName"><b>${names[id]}</b><small></small></span>
            <span class="msDetail"></span></span><span class="msResult"></span></label>`).join('')}</div>
        <div id="msConflict" hidden><p>体检范围已被更新。你的选择仍保留，请对照最新设置后再保存。</p>
          <div id="msChanged"></div><button type="button" id="msMerge">保留我的改动并核对</button></div>
        <div id="msPreview" role="status" hidden></div>
        <div class="msHead msActions"><p role="status" id="msNote"></p>
          <div><button type="button" id="msDiscard" disabled>放弃更改</button>
            <button type="button" class="primary" id="msSave" disabled>保存范围</button></div></div>
      </section>
      <section class="panel msBox" aria-labelledby="msDockTitle">
        <div class="msHead"><h2 id="msDockTitle">${icon('server')}Docker 容器</h2>
          <a href="#certificates">证书管理 ${icon('next')}</a></div>
        <p>按 Compose 项目分组。必需项按已生效的范围标注。未设探针表示 Docker 没有配置健康检查，服务连通性请结合上方体检判断。</p>
        <div class="msHead msFilterBar">
          <select id="msFilter" aria-label="按容器状态筛选">
            <option value="">全部容器</option><option value="required">必需容器</option>
            <option value="attention">必需且待处理</option><option value="optional">可选容器</option>
          </select><small id="msCount" role="status"></small>
        </div>
        <div id="msContainers"></div>
      </section>
    </div>`;
    const panel=root.querySelector('#msServices'),get=id=>panel.querySelector('#ms'+id);
    const controls=[...panel.querySelectorAll('#msGroups input')];
    let latest=null,base=null,draft=new Set(),saving=false,reading=false,offline=false;
    let serial=0,next=0,message='',readError=false;
    const current=()=>panel.isConnected&&panel.parentNode===root&&page==='management'&&
      location.hash.split('?')[0]==='#management/services'&&pool&&!pool.demo&&isAdmin()&&
      actor===pool.user.id&&token===activeToken&&sessionStorage.getItem(tokenKey)===token;
    const dirty=()=>!!base&&!equal(draft,base.required);
    const conflict=()=>dirty()&&(base.revision!==latest.revision||
      !equal(new Set(base.required),latest.required)||!equal(new Set(base.locked),latest.locked));
    const stale=()=>!latest?.checkedAt||latest.stale||pool.now-latest.checkedAt>=180000;
    const reportUnavailable=()=>offline||readError||stale();
    const limited=()=>reportUnavailable()||!latest?.available;
    const replace=()=>{base=latest;draft=new Set(base?.required??[])};
    function sync(){
      const locked=limited()||saving,changed=conflict();
      for(const input of controls){
        const id=input.value,forced=latest?.locked.includes(id);
        input.checked=forced||draft.has(id);
        input.disabled=locked||forced||changed;
        const item=input.parentElement;
        item.dataset.selected=String(input.checked);
        item.querySelector('small').textContent=forced?'固定':input.checked?'必需':'可选';
      }
      get('Conflict').hidden=!changed;
      if(changed)get('Changed').textContent='最新必需项 · '+latest.required.map(id=>names[id]).join('、');
      const preview=get('Preview');
      preview.hidden=!dirty()||changed;
      if(!preview.hidden){
        const added=groups.filter(id=>draft.has(id)&&!base.required.includes(id));
        const removed=base.required.filter(id=>!draft.has(id));
        const affected=limited()?[]:latest.checks.filter(c=>removed.includes(c.id)&&c.state!=='ok');
        const describe=ids=>ids.map(id=>names[id]).join('、');
        preview.textContent=[added.length?'将纳入 '+describe(added):'',removed.length?'将移出 '+describe(removed):'',
          affected.length?'移出后，'+describe(affected.map(c=>c.id))+' 的异常或待确认状态将不再计入体检汇总。':''].filter(Boolean).join(' · ');
        preview.classList.toggle('msCaution',!!affected.length);
      }
      get('Read').disabled=offline||saving||reading;
      get('Merge').disabled=locked||reading;
      const first=latest?.revision===0;
      get('Save').disabled=locked||(!first&&!dirty())||changed||reading;
      get('Save').textContent=first&&!dirty()?'固定当前范围':'保存范围';
      get('Discard').disabled=saving||!dirty();
      get('Note').textContent=saving?'正在保存…':limited()?'请在获得有效报告后再保存。':changed?'请先核对冲突。':
        message||(dirty()?'已选 '+draft.size+' 项，尚未保存。':first?'当前范围随部署自动调整，保存后按所选服务检查。':
          '已选 '+draft.size+' 项，固定项不可取消。');
    }
    function paint(){
      // A fresh host report can confirm Docker is down. Keep container details
      // and edits on hold, but show the failure and independent host checks.
      const held=limited(),unknown=reportUnavailable();
      const checks=latest?.checks??[],must=checks.filter(c=>c.required);
      const problems=must.filter(c=>c.state!=='ok');
      const dockerDown=problems.some(c=>c.id==='docker'&&c.state==='error');
      const reason=offline?'与调度器的连接已中断。':readError?'无法读取最新报告，请重试。':
        !latest?.checkedAt?'暂无报告，请核对调度 Mac 上的自动体检服务。':
        stale()?'报告已过期，请检查体检服务和登录启动设置。':
        !latest.available?(dockerDown?'无法连接本机 Docker 引擎，请检查 Docker 是否在运行。':'容器清单不可用，请检查 Docker 和体检服务版本。'):'';
      const state=unknown?'unknown':problems.some(c=>c.state==='error')?'error':problems.length?'warn':'ok';
      const label=unknown?'待确认':problems.length?problems.length+' 项待处理':'必需项正常';
      const when=latest?.checkedAt?date(latest.checkedAt):'';
      update(get('Summary'),badge(state,label)+`<span>${esc(reason)}${when?(unknown?' 上次记录 ':'采集于 ')+esc(when):''}
        ${unknown?'':' · 每分钟采集，刷新只读取最近报告'}</span>`);
      get('Origin').textContent=!latest?'':latest.revision?'已保存 · 第 '+latest.revision+' 版':'自动识别';
      const rows=latest?.containers??[],count=rows.filter(c=>c.status==='running').length;
      const numbers=[['必需项通过',(must.length-problems.length)+' / '+must.length],
        ['未纳入汇总',checks.length-must.length],['运行中容器',held?'—':count+' / '+rows.length]];
      update(get('Counters'),numbers.map(([name,value])=>`<div><span>${name}</span><strong>${unknown?'—':value}</strong></div>`).join(''));
      update(get('Host'),['startup','docker'].map(id=>{
        const row=checks.find(r=>r.id===id);
        return `<div><b>${id==='startup'?'登录启动':'Docker'}</b>${badge(unknown?'unknown':row.state,unknown?'待确认':labels[row.state])}
          <p>${esc(row?.detail??'暂无记录')}</p></div>`;
      }).join(''));
      for(const input of controls){
        const row=checks.find(c=>c.id===input.value);
        const label=input.parentElement;
        label.querySelector('.msDetail').textContent=row?.detail??'暂无记录';
        update(label.querySelector('.msResult'),badge(unknown?'unknown':row.state,unknown?'待确认':labels[row.state]));
      }
      const filter=get('Filter'),mode=filter.value;
      filter.disabled=held;
      const visible=rows.filter(c=>!mode||(mode==='optional'?!c.required:
        c.required&&(mode==='required'||!held&&containerTone(c)!=='ok')));
      get('Count').textContent=held?'等待最新报告':'显示 '+visible.length+' / '+rows.length+' 个容器';
      const cardsByProject=Object.entries(projects).map(([project,label])=>{
        const members=visible.filter(c=>c.project===project);
        if(!members.length)return '';
        const cards=members.map(row=>{
          const tone=held?'unknown':containerTone(row);
          return `<div class="msUnit"><span><b>${esc(row.name)}</b>${badge(tone,held?'待确认':status[row.status])}</span>
            <dl><div><dt>体检范围</dt><dd>${row.required?'必需':'可选'}</dd></div>
              <div><dt>自动重启</dt><dd>${held?'待确认':esc(restart[row.restart])}</dd></div>
              <div><dt>健康检查</dt><dd>${held?'待确认':esc(health[row.health])}</dd></div>
              <div><dt>容器状态</dt><dd>${labels[tone]}</dd></div></dl></div>`;
        }).join('');
        return `<article><h3>${label}<small>${project}</small></h3>${cards}</article>`;
      }).join('');
      update(get('Containers'),cardsByProject||'<p>'+(held?'等待最新报告。':mode==='attention'?'当前必需容器均正常。':'没有匹配的容器。')+'</p>');
      sync();
    }
    async function read(force=false){
      if(!current())return;
      if(!$('#warning').hidden){
        if(!offline){offline=true;serial++;reading=false;saving=false;next=0;paint()}
        return;
      }
      if(saving||reading)return;
      if(!force&&performance.now()<next){
        if(latest&&!latest.stale&&stale()){latest.stale=true;paint()}
        return;
      }
      const ticket=++serial;
      reading=true;
      sync();
      try{
        const data=await request('services');
        if(ticket!==serial||!current())return;
        if(!goodReport(data))throw Error();
        const retain=dirty();
        latest=data;
        if(!retain)replace();
        readError=false;offline=false;
      }catch{
        if(ticket!==serial||!current())return;
        readError=true;offline=false;
      }finally{
        if(ticket===serial&&current()){reading=false;next=performance.now()+10000;paint()}
      }
    }
    get('Read').onclick=()=>read(true);
    get('Filter').onchange=()=>{if(current())paint();};
    get('Groups').onchange=e=>{
      if(!current()||limited()||saving||conflict()||!controls.includes(e.target))return sync();
      const {checked,value}=e.target;
      if(checked)draft.add(value);else draft.delete(value);
      message='';sync();
    };
    get('Discard').onclick=()=>{
      if(!current()||saving)return;
      replace();message='';sync();
    };
    get('Merge').onclick=()=>{
      if(!current()||!conflict()||limited()||saving||reading)return;
      const edited=groups.filter(id=>base.required.includes(id)!==draft.has(id));
      const mine=draft;
      replace();
      for(const id of edited)if(!latest.locked.includes(id)){
        if(mine.has(id))draft.add(id);else draft.delete(id);
      }
      message=dirty()?'已合并最新设置，请核对后保存。':'已与最新设置一致。';sync();
    };
    get('Save').onclick=async()=>{
      if(!current()||!$('#warning').hidden||limited()||saving||reading||(!dirty()&&latest.revision!==0)||conflict())return;
      const ticket=++serial;
      saving=true;sync();
      let reread=false;
      try{
        const data=await request('services',{revision:base.revision,required:groups.filter(id=>draft.has(id))});
        if(ticket!==serial||!current())return;
        if(!goodReport(data))throw Error();
        latest=data;replace();
        message='已保存，新的体检范围已生效。';
      }catch(e){
        if(ticket!==serial||!current())return;
        message=e.status===409?'体检范围或报告已变化，请重新核对。':'保存结果未确认，请核对最新设置。';
        reread=true;
      }finally{
        if(current()&&ticket===serial){
          saving=false;
          if(reread)await read(true);
          else paint();
        }
      }
    };
    return {read,current};
  }
  return root=>{
    if(!root||!pool||!isAdmin()||pool.demo)return;
    let session=sessions.get(root);
    if(!session?.current()){session=mount(root);sessions.set(root,session)}
    return session.read();
  };
})();
