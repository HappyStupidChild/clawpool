'use strict';

function renderOpenClaw(){
  if(page!=='openclaw'||!canOpen('openclaw'))return;
  const root=$('#content'),actor=pool.user.id,token=activeToken;
  const tab=location.hash.split('/')[1]||'instances';
  const old=$('#ocCenter');
  if(old?.session===actor+'/'+tab&&old.refreshOC)return old.refreshOC();
  const titles={instances:'实例与 Gateway',templates:'运行模板',moves:'智能体迁移'};
  root.innerHTML=`<div id="ocCenter"><div class="mgTabs" aria-label="OpenClaw 视图">
    ${Object.entries(titles).map(([id,title])=>`<a href="#openclaw/${id}" ${tab===id?'aria-current="page"':''}>${icon(id==='moves'?'agentsIcon':id==='templates'?'controls':'ocIcon')}${title}</a>`).join('')}
    <a href="#agents">${icon('agentsIcon')}智能体目录</a><a href="#management/configuration">${icon('server')}模型与服务商</a>
    <a href="#management/verification">${icon('controls')}配置核验</a><a href="#management/versions">${icon('updateIcon')}版本与升级</a></div>
    <section class="panel dcSection"><div class="dcLine"><h2>${titles[tab]||titles.instances}</h2>
      <div class="dcActions"><button id="ocRefresh">${icon('refresh')} 刷新</button>
      ${tab==='templates'?'<button type="button" class="primary" id="ocNew">新建模板</button>':
        tab==='moves'?'<button type="button" class="primary" id="ocNew">新建迁移</button>':''}</div></div>
      <p id="ocIntro"></p><p id="ocState" role="status"></p>
      <label>筛选<input id="ocQuery" type="search" placeholder="设备名称、编号或模板名"></label>
      <div id="ocList"></div></section></div>`;
  const panel=$('#ocCenter');
  panel.session=actor+'/'+tab;
  const current=()=>panel.isConnected&&page==='openclaw'&&canOpen('openclaw')&&pool.user.id===actor&&
    token===activeToken&&sessionStorage.getItem(tokenKey)===token&&(location.hash.split('/')[1]||'instances')===tab;
  const ensure=()=>{if(!current()||!operationOnline())throw Error('连接或账号已变化，请重新进入本页。');};
  const label=id=>agentWithId(findNode(id)?.name,id);
  const cfg=(verb,body={})=>request('runtime-templates/'+verb,body);
  const moves=(verb,body={})=>request('agent-transfers/'+verb,body);
  const fields={model:'主模型',fallbacks:'备用模型',imageModel:'图像模型',maxConcurrent:'主并发',subagentConcurrency:'子智能体并发',timeoutSeconds:'超时秒数'};
  const values=v=>esc((Array.isArray(v)?v.join('、')||'空列表':v)??'未设置');
  const summary=s=>Object.keys(fields).filter(k=>k in s).map(k=>fields[k]+' '+values(s[k])).join(' · ');
  const act=(verb,i,text)=>`<button data-oc="${verb}" data-index="${i}">${text}</button>`;
  const title={instances:'配置来自设备最近一次上报。模板比较保存值，实际运行状态请在配置核验中查看。',
    templates:'按设备预览每个字段的实际差异。旧版本可重新应用，不包含密钥、服务商地址或本机授权。',
    moves:'仅在同部门设备间创建并交接模型、技能范围和岗位策略。目标确认前暂停接单。不会复制会话、文件、登录状态，也不删除原智能体。'};
  $('#ocIntro').textContent=title[tab]||title.instances;
  let data,next=0,busy=false,error='';
  function draw(){
    if(!current())return;
    const blocked=busy||!!error||!operationOnline();
    $('#ocRefresh').disabled=busy||!operationOnline();
    if($('#ocNew'))$('#ocNew').disabled=blocked||!data;
    $('#ocState').textContent=!operationOnline()?'已离线，暂时无法操作。':error||(busy?'正在读取…':'');
    if(!data||error||!operationOnline()){if(!busy)$('#ocList').replaceChildren();return;}
    const q=$('#ocQuery').value.toLowerCase().trim();
    const match=(...s)=>s.join(' ').toLowerCase().includes(q);
    let rows;
    if(tab==='moves')rows=data.items.map((r,i)=>{
      if(!match(label(r.source),label(r.target),r.agent,r.member))return '';
      return `<article class="suRow"><div>${esc(label(r.source))} / ${esc(r.agent)}<small>→ ${esc(label(r.target))} / ${esc(r.member)}</small></div>
        <div>${esc(r.reason)}<small>${date(r.updatedAt)}</small></div>
        <a href="#nodes/${esc(r.target)}/commands">运维记录 · ${esc(commandStates[r.status]||'待核对')}</a>
        <div class="dcActions">${r.next?act(r.next,i,r.next==='complete'?'确认交接':'同步技能'):''}
        ${!['done','stopped'].includes(r.stage)?act('stop',i,'结束迁移'):''}</div></article>`;
    });
    else if(tab==='templates')rows=data.templates.map((r,i)=>{
      if(!match(r.name))return '';
      const latest=!data.templates.some(x=>x.id===r.id&&x.version>r.version);
      return `<article class="suRow"><div><b>${esc(r.name)}</b> · v${r.version}<small>${latest?'当前版本':'历史版本'} · ${esc(r.actor)}</small></div>
        <div>${summary(r.change)}</div><div>关联 ${data.nodes.filter(x=>x.assignment?.template===r.id&&x.assignment.version===r.version).length} 台
          <small>${date(r.at)}</small></div><div class="dcActions">${latest?act('version',i,'新版本'):''}${act('apply',i,latest?'预览应用':'回退预览')}</div></article>`;
    });
    else rows=data.nodes.map((r,i)=>{
      const n=findNode(r.node),a=r.assignment;
      if(!match(label(r.node),a?.name))return '';
      const notice=a?.stale?'设备身份已变化':r.blocked||(!a?'未绑定模板':a.different.length?a.different.length+' 项差异':'保存值一致');
      return `<article class="suRow">
        <div><a href="#nodes/${esc(r.node)}">${esc(label(r.node))}</a>
        <small>OpenClaw ${esc(n?.machine?.version||'未报告')} · ${n?.online?n.machine?.gateway?'Gateway 正常':'Gateway 异常':'已离线'}</small></div>
        <div>${values(r.saved.model||n?.machine?.model||'未报告模型')}<small>${n?.machine?.agents?.length??0} 个智能体 · ${r.plugins.length} 个插件配置</small></div>
        <div>${esc(notice)}<small>${a?esc(a.name)+' · v'+a.version+' · '+Object.keys(a.overrides).length+' 项例外':'可在运行模板中关联'}</small></div>
        <div class="dcActions">${act('report',i,'配置与差异')}<a href="#nodes/${esc(r.node)}/agents">智能体与技能</a></div></article>`;
    });
    update($('#ocList'),rows.join('')||'<p>暂无符合条件的记录。</p>');
    panel.querySelectorAll('[data-oc]').forEach(b=>{b.disabled=blocked;});
  }
  async function load(){
    if(busy||!current()||!operationOnline())return draw();
    busy=true;error='';draw();
    try{data=await (tab==='moves'?moves('list'):cfg('list'));}
    catch{error='读取失败，请重新核对连接及管理权限。';}
    finally{next=Date.now()+15000;busy=false;draw();}
  }
  function create(t){
    const models=[...new Set(data.nodes.flatMap(n=>n.models))].sort();
    const list=(value='')=>['',...new Set([...models,...(value?[value]:[])])].map(m=>
      `<option value="${esc(m)}" ${m===value?'selected':''}>${esc(m||'不修改')}</option>`).join('');
    edit(t?'保存为新版本':'新建运行模板',`<div class="dcDialog" id="ocCreate">
      <label>模板名称<input required maxlength="48" name="name" value="${esc(t?.name||'')}"></label>
      <p>仅选择需要管理的项目。模型来自设备上报的允许清单，应用时再次核验每台设备。</p>
      <div class="ocGrid">${Object.keys(fields).filter(k=>k!=='fallbacks').map(k=>
        `<label>${fields[k]}${k==='model'||k==='imageModel'?`<select name="${k}">${list(t?.change[k])}</select>`:
          `<input type="number" min="1" max="${k==='timeoutSeconds'?86400:64}" name="${k}" placeholder="不修改" value="${t?.change[k]??''}">`}</label>`).join('')}</div>
      <label class="ocChoice"><input type="checkbox" name="replace" ${t?.change.fallbacks?'checked':''}> 替换备用模型列表，全部留空将清空</label>
      <div class="ocGrid">${Array.from({length:Math.max(3,t?.change.fallbacks?.length??0)},(_,i)=>
        `<label>备用顺序 ${i+1}<select name="fallback">${list(t?.change.fallbacks?.[i])}</select></label>`).join('')}</div>
      </div>`,'保存模板',async form=>{
      ensure();
      const change={type:'runtime'};
      for(const k in fields)if(form.get(k))change[k]=['model','imageModel'].includes(k)?form.get(k):Number(form.get(k));
      if(form.has('replace'))change.fallbacks=form.getAll('fallback').filter(Boolean);
      if(!form.has('replace')&&form.getAll('fallback').some(Boolean))throw Error('请勾选替换备用模型列表。');
      if(Object.keys(change).length<2)throw Error('请至少选择一个运行参数。');
      await cfg('save',{id:t?.id??'',version:t?.version??0,name:form.get('name').trim(),change});
      await load();return '已保存新版本，尚未下发。';
    });
  }
  function deploy(t,pin=''){
    const requestId=crypto.randomUUID();
    let preview=null;
    edit('应用 '+t.name+' · v'+t.version,`<div id="ocApply" class="dcDialog">
      <p>${summary(t.change)}</p><p>最多选择 50 台。应用新版本将替换原绑定和原有例外，未选中的配置不会被清除。</p>
      <div class="ocScroll">${data.nodes.map(n=>`<label class="ocChoice"><input type="checkbox" name="node" value="${esc(n.node)}"
        ${pin===n.node?'checked':''} ${n.blocked?'disabled':''}>${esc(label(n.node))} · ${esc(n.blocked||n.assignment?.name||'未绑定')}</label>`).join('')}</div>
      <div class="ocGrid">${['maxConcurrent','subagentConcurrency','timeoutSeconds'].filter(k=>k in t.change).map(k=>
        `<label>单机覆盖 · ${fields[k]}<input name="${k}" type="number" min="1" max="${k==='timeoutSeconds'?86400:64}" placeholder="沿用模板"></label>`).join('')}</div>
      <div id="ocPreview" role="status"></div></div>`,'核对差异',async form=>{
      ensure();
      const nodes=form.getAll('node'),overrides={};
      for(const k in fields)if(form.get(k))overrides[k]=Number(form.get(k));
      if(!nodes.length)throw Error('请勾选目标设备。');
      const spec={id:t.id,version:t.version,nodes,overrides},input=JSON.stringify(spec);
      if(preview?.input!==input){
        const result=await cfg('preview',spec);ensure();
        $('#ocPreview').innerHTML=result.targets.map(n=>`<p><b>${esc(label(n.node))}</b> · ${esc(n.blocked||
          (n.different.length?'将下发':'仅更新关联'))}${n.replacesOverrides?' · 将替换原例外':''}<br>
          ${n.different.map(k=>fields[k]+' · '+values(n.saved[k])+' → '+values(result.change[k])).join('<br>')}</p>`).join('');
        if(result.targets.some(x=>x.blocked))throw Error('存在不可下发设备，请调整选择。');
        preview={input,revision:result.revision};$('#save').textContent='确认应用';return false;
      }
      if(!confirm('确认关联 '+nodes.length+' 台设备并下发存在差异的配置？'))return false;
      ensure();const result=await cfg('apply',{requestId,spec,revision:preview.revision});
      await load();return '已提交 '+result.ids.length+' 项变更，请核对运维回执与实际生效状态。';
    });
    $('#ocApply').oninput=()=>{preview=null;$('#save').textContent='核对差异';$('#ocPreview').replaceChildren();};
  }
  function report(r){
    const a=r.assignment,n=r.node;
    info('设备配置 · '+label(n),`<div class="dcDialog"><h3>已保存的运行参数</h3>
      <p>${summary(r.saved)||'暂无完整配置报告'}</p>
      <p>插件配置 · ${r.plugins.map(p=>esc(p.id)+'（'+(p.enabled===true?'启用':p.enabled===false?'停用':'状态未知')+'）').join('、')||'未报告'}</p>
      ${a?`<h3>${esc(a.name)} · v${a.version}</h3><p>${summary(a.change)}</p>
        <p>最近下发 · ${esc(commandStates[a.status]||'无操作')} · 例外 ${summary(a.overrides)||'无'}</p>
        <p>${a.different.map(k=>fields[k]+' · 设备 '+values(r.saved[k])+' / 目标 '+values(a.change[k])).join('<br>')||'已保存字段与模板一致'}</p>
        <div class="dcActions"><button type="button" id="ocReapply">恢复模板配置</button>
        ${a.different.length?'<button type="button" id="ocAccept">接受差异为单机例外</button>':''}
        <button type="button" id="ocDetach">解除关联</button></div>`:''}
      <div class="dcActions"><a href="#management/configuration/${esc(n)}">模型与配置</a>
      <a href="#nodes/${esc(n)}">Gateway 与设备</a><a href="#nodes/${esc(n)}/commands">配置历史</a></div></div>`);
    if(!a)return;
    $('#ocReapply').onclick=()=>deploy(data.templates.find(t=>t.id===a.template&&t.version===a.version),n);
    for(const [id,action] of [['ocAccept','accept'],['ocDetach','detach']]){
      const button=$('#'+id);if(!button)continue;
      button.onclick=async()=>{
        if(!confirm(button.textContent+' · '+label(n)+'？仅改变调度端关联。'))return;
        try{
          ensure();button.disabled=true;
          await cfg('adjust',{node:n,revision:a.revision,deviceRevision:r.revision,action,fields:a.different});
          if(current()){editor.close();await load();}
        }catch(e){if(current())$('#editError').textContent=e.message;}
        finally{button.disabled=false;}
      };
    }
  }
  function migrate(){
    const available=pool.nodes.filter(n=>n.online&&n.machine&&!n.mock&&!n.setupPending&&!n.paused);
    const nodes=available.map(n=>option(n.id,label(n.id))).join('');
    const requestId=crypto.randomUUID();
    let preview;
    edit('新建跨设备迁移',`<div class="dcDialog" id="ocMove">
      <div class="ocGrid"><label>来源设备<select name="source">${nodes}</select></label>
      <label>来源智能体<select name="agent"></select></label>
      <label>目标设备<select name="target"></select></label>
      <label>新 ID<input name="member" maxlength="64" required pattern="[a-z][a-z0-9_\\-]*" placeholder="例 research-02"></label></div>
      <label class="ocChoice"><input type="checkbox" name="skills" checked> 核对并同步已安装技能的启用范围</label>
      <label class="ocChoice"><input type="checkbox" name="move"> 确认交接时暂停来源智能体在平台接单</label>
      <p>保留来源智能体。新 ID 不能是 main、default 或已存在的名称。需分别处理身份文件、工作空间、历史会话、登录凭据和定时任务。</p>
      <p id="ocPreview" role="status"></p></div>`,'检查兼容性',async form=>{
      ensure();
      const spec={...Object.fromEntries(form),skills:form.has('skills'),move:form.has('move')};
      const input=JSON.stringify(spec);
      if(preview?.input!==input){
        const {plan,revision}=await moves('preview',spec);ensure();
        $('#ocPreview').textContent=plan.source+' / '+plan.agent+' → '+plan.target+' / '+plan.member+
          ' · 模型 '+plan.model+' · 同步技能 '+plan.names.length+' 项 · 岗位 '+(plan.policy.roles.join('、')||'无');
        preview={revision,input};$('#save').textContent='确认创建目标';return false;
      }
      if(!confirm('在 '+label(spec.target)+' 创建 '+spec.member+' 并暂停接单，等待核对？'))return false;
      ensure();await moves('start',{spec,requestId,revision:preview.revision});await load();
      return '已提交创建，请等待回执，核对后再交接。';
    });
    const source=$('#ocMove [name=source]'),agent=$('#ocMove [name=agent]'),target=$('#ocMove [name=target]');
    source.onchange=()=>{
      const from=available.find(n=>n.id===source.value);
      agent.innerHTML=(from?.agents||[]).map(id=>option(id,nodeAgentText(from,id))).join('');
      target.innerHTML=available.filter(n=>n!==from&&n.department===from?.department&&n.machine.managed&&n.machine.delegation)
        .map(n=>option(n.id,label(n.id))).join('');
      $('#save').disabled=!agent.value||!target.value;
      $('#editError').textContent=$('#save').disabled?'缺少已授权的来源智能体或同部门可管理的目标设备。':'';
    };
    source.onchange();
    $('#ocMove').oninput=()=>{preview=null;$('#save').textContent='检查兼容性';$('#ocPreview').textContent='';};
  }
  $('#ocRefresh').onclick=load;
  $('#ocQuery').oninput=draw;
  if($('#ocNew'))$('#ocNew').onclick=()=>tab==='moves'?migrate():create();
  $('#ocList').onclick=async e=>{
    const b=e.target.closest('[data-oc]');if(!b||busy||error)return;
    const action=b.dataset.oc,i=Number(b.dataset.index);
    try{
      ensure();
      if(action==='report')return report(data.nodes[i]);
      if(action==='version')return create(data.templates[i]);
      if(action==='apply')return deploy(data.templates[i]);
      const r=data.items[i];
      if(!confirm(b.textContent+' · '+r.source+'/'+r.agent+' → '+r.target+'/'+r.member+'？'+
        (action==='stop'?'结束后，清单中已有的目标智能体将暂停接单，保留本机数据。':r.reason)))return;
      ensure();b.disabled=true;await moves('advance',{id:r.id,operation:r.operation,action});await load();
    }catch(error){if(current()){toast(error.message);b.disabled=false;}}
  };
  panel.refreshOC=()=>Date.now()>=next?load():draw();
  load();
}
