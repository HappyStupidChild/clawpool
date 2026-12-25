'use strict';

// Department keys and (department, position ID) pairs remain stable after
// renaming. Never resolve a click by display name or a row's position in a poll.
function organizationPage(){
  const menu={users:'用户权限',departments:'部门管理',positions:'岗位管理'};
  const section=location.hash.split('/')[1];
  const active=Object.hasOwn(menu,section)?section:'users';
  const members=()=>'<div class="orgActions" role="group" aria-label="用户管理操作">'+coverageEntry('Users')+targetGuidesEntry()+
    (pool.demo||!pool.organization?'':`<button type="button" class="adLink" data-action="inactiveUsers" aria-haspopup="dialog">${icon('clock')}停用记录</button>`)+'</div>'+usersPage();
  if(pool.demo||!isAdmin())return members();
  const glyph={users:'people',departments:'orgIcon',positions:'roleIcon'};
  const tabs=`<div class="mgTabs" id="orgTabs" role="navigation" aria-label="组织管理">${Object.entries(menu).map(([key,label])=>
    `<a href="#users${key==='users'?'':'/'+key}"${active===key?' aria-current="page"':''}>${icon(glyph[key])}${label}</a>`).join('')}</div>`;
  if(active==='users')return tabs+members();
  return tabs+(pool.organization?organizationDirectory.list(active):empty('暂未获取到组织数据，请刷新后重试。'));
}

const organizationDirectory=(()=>{
  const title=position=>position?'岗位':'部门';
  const display=d=>!d.id?'未分组（无部门）':agentWithId(d.name,d.id);
  const department=id=>pool.organization.departments.find(d=>d.id===id);
  const team=id=>id?display(department(id)||{id}):'未分组（无部门）';
  const identity=(id,unit)=>unit===undefined?department(id):
    pool.organization.positions.find(p=>p.id===id&&p.department===unit);
  const locationText=r=>r.department===undefined?'部门标识 · '+(r.id||'未分组'):team(r.department)+' · 岗位 ID '+r.id;
  const action=(type,text,style='')=>`<button type="button" class="${style}" data-org="${type}">${text}</button>`;
  const rowKey=r=>`data-org-id="${esc(r.id)}"${r.department===undefined?'':' data-org-department="'+esc(r.department)+'"'}`;
  const live=()=>pool&&isAdmin()&&!pool.demo&&pool.organization&&page==='users'&&activeToken===sessionStorage.getItem(tokenKey);
  const writable=()=>live()&&$('#warning').hidden;
  const summary=r=>`<div class="orgIdentity"><strong>${esc(r.name||r.id||'未分组')}</strong><small>${esc(locationText(r))}</small></div>`;
  const status=r=>r.archived?'archived':r.revision?'active':'found';

  function list(section){
    const positions=section==='positions',org=pool.organization;
    const rows=org[section],current=$('#orgPage')?.dataset.section===section;
    const nodes=new Map(pool.nodes.map(n=>[n.id,n]));
    const departments=new Map(org.departments.map(d=>[d.id,display(d)]));
    const query=$('#search').value.trim();
    const people=new Map(query?pool.users.map(u=>[u.id,agentWithId(u.displayName,u.id)]):[]);
    const labels=new Map(query&&positions?pool.nodes.flatMap(n=>(n.machine?.agents||[]).map(a=>[n.id+'/'+a.id,a.name])):[]);
    const filter=current&&$('#orgState')?.value||'';
    // Encode the department independently so an empty key cannot mean "all".
    const selection=current&&positions&&$('#orgDepartment')?.value||'';
    const group=org.departments.find(d=>JSON.stringify(d.id)===selection);
    const stateLabels={active:'已登记',found:'自动发现',archived:'已归档'};
    const coverage=current&&$('#orgCoverage')?.value||'';
    const coverageLabels=positions?{gap:'已授权但无接单成员',empty:'未分配智能体',idle:'无授权员工'}:
      {gap:'有用户但无设备',empty:'未关联设备',idle:'无关联用户'};
    const registered=pool.registeredNodes&&new Set(pool.registeredNodes);
    const hasTarget=r=>r.targets.some(t=>(!registered||registered.has(t.node))&&nodes.get(t.node)?.agents?.includes(t.agent));
    const filtered=rows.filter(r=>{
      if(filter&&filter!==status(r)||selection&&(!group||r.department!==group.id))return false;
      if(coverage==='idle'&&r.users.length||coverage==='empty'&&(positions?r.targets:r.nodes).length||
        coverage==='gap'&&(r.archived||!r.users.length||(positions?hasTarget(r):r.nodes.length)))return false;
      if(!query)return true;
      const text=positions?[departments.get(r.department),...r.targets.flatMap(t=>[t.node,nodes.get(t.node)?.name,t.agent,labels.get(t.node+'/'+t.agent)])]:
        [...r.positions,...r.nodes.flatMap(id=>[id,nodes.get(id)?.name])];
      return match(r.name,r.id,r.description,r.users.map(id=>people.get(id)||id).join(' '),text.join(' '),r.id?'':'未分组');
    });
    const limit=current&&$('#orgRows')?.dataset.search===$('#search').value?Number($('#orgRows').dataset.limit):24;
    function row(r){
      const stat=(key,count,label)=>action(key,`<b>${count}</b><span>${label}${icon('next')}</span>`,'orgMetric');
      const name=r.id?r.name||r.id:'未分组';
      const note=positions&&!r.archived&&r.users.length?(!r.targets.length?'已有员工授权，尚未分配智能体':
        hasTarget(r)?'':'已有员工授权，当前无任职智能体参与接单'):'';
      return `<article class="orgRow" ${rowKey(r)}>
        <div class="orgMain"><div><h3>${esc(name)}</h3>${r.id?`<span class="orgBadge ${status(r)}">${stateLabels[status(r)]}</span>`:''}</div>
          <small>${esc(r.id?locationText(r):'尚未指定部门的设备和岗位')}</small>
          ${r.description?`<p>${esc(r.description)}</p>`:''}${note?`<p class="orgCaution">${note}</p>`:''}</div>
        <div class="orgStats">${stat('users',r.users.length,positions?'授权员工':'用户')}
          ${positions?stat('targets',r.targets.length,'智能体'):stat('nodes',r.nodes.length,'设备')+stat('positions',r.positions.length,'岗位')}
          ${!positions&&r.documents?`<small>${r.documents} 份资料</small>`:''}</div>
        <div class="orgTools">${positions&&!r.archived?action('assign','分配智能体','orgAccent'):''}
          ${r.id&&!r.archived?action('edit',r.revision?'编辑':'登记'):''}
          ${r.id?action('archive',r.archived?'恢复':'归档','simple'):action('newPosition','新建岗位')}</div></article>`;
    }
    const intro=positions?'按部门管理岗位。把多台 Mac 上的智能体分配到同一岗位，供已授权员工使用。':
      '登记已有部门或新建部门。所属部门决定员工可以使用的设备和共享资料。';
    return `<section id="orgPage" data-section="${section}" class="panel">
      <div class="orgHeading"><div><h2>${positions?'岗位目录':'部门目录'}</h2><p>${intro}</p></div>
        <div class="orgTools">${positions?action('blueprints','岗位方案'):''}${action('new',icon('add')+'新建'+title(positions),'primary')}</div></div>
      <div class="orgFilters">${positions?`<select id="orgDepartment" aria-label="按部门筛选">${option('','全部部门')}${org.departments.map(d=>
        `<option value="${esc(JSON.stringify(d.id))}" ${group===d?'selected':''}>${esc(display(d))}</option>`).join('')}
        ${selection&&!group?`<option value="${esc(selection)}" selected>所选部门已不在目录中</option>`:''}</select>`:''}
        <select id="orgState" aria-label="按登记状态筛选">${option('','全部状态')}${Object.entries(stateLabels).map(([v,s])=>
          `<option value="${v}" ${filter===v?'selected':''}>${s}</option>`).join('')}</select>
        <select id="orgCoverage" aria-label="按关联情况筛选">${option('','全部关联情况')}${Object.entries(coverageLabels).map(([v,s])=>
          `<option value="${v}" ${coverage===v?'selected':''}>${s}</option>`).join('')}</select>
        <small role="status">${filtered.length} / ${rows.length} ${positions?'个岗位':'个部门'}</small></div>
      <div id="orgRows" data-limit="${limit}" data-search="${esc($('#search').value)}">${filtered.slice(0,limit).map(row).join('')||
        `<p class="orgBlank">${rows.length?'没有匹配的'+title(positions)+'，可调整筛选条件。':'还没有'+title(positions)+'，请点击「新建'+title(positions)+'」。'}</p>`}</div>
      ${filtered.length>limit?action('more','再显示 '+Math.min(24,filtered.length-limit)+' 项','simple orgMore'):''}</section>`;
  }

  function conflict(reason){
    info('需要重新核对',`<div class="orgDialog"><p>${esc(reason)}</p>
      <p>刷新后请重新检查当前记录与关联范围。</p>${action('reload','刷新目录','primary')}</div>`);
  }
  async function write(path,data,notice){
    if(!writable())throw Error('同步中断，请在恢复连接后重新核对。');
    const form=$('.orgDialog');
    form.inert=true;
    try{
      await request('organization/'+path,data);
      return notice;
    }catch(err){
      if(!form.isConnected||!live())return false;
      if(err.status===409||err.status===404||!err.status||err.status>=500){
        conflict(err.status===409||err.status===404?err.message:'没有收到保存确认，请核对实际状态。');
        return false;
      }
      throw err;
    }finally{form.inert=false;}
  }

  function form(position,r,defaultTeam){
    const type=title(position),editing=!!r;
    const teams=pool.organization.departments.filter(d=>d.id&&!d.archived);
    const idLabel=position?'岗位 ID':'部门标识';
    edit((!editing?'新建':r.revision?'编辑':'登记')+type,`<div class="orgDialog" id="orgForm">
      ${position&&!editing?`<label>所属部门<select name="department" required>${option('','请选择部门')}${teams.map(d=>
        option(JSON.stringify(d.id),display(d))).join('')}${option('""','未分组（无部门）')}</select></label>`:''}
      ${editing?summary(r):`<label>${idLabel}<input name="id" required maxlength="64" autocapitalize="none" spellcheck="false"
        placeholder="${position?'例如 brief':'例如 市场部'}"></label>`}
      <p>${idLabel}保存后不可修改。${position?'同一部门内 ID 唯一，以字母或数字开头，可含下划线和短横线。':'员工、设备和部门月报沿用此标识。'}</p>
      <label>显示名称<input name="name" maxlength="64" required value="${esc(r?.name||r?.id)}" placeholder="${position?'例如 周报编辑':'例如 市场运营部'}"></label>
      <label>说明（选填）<textarea name="description" rows="3" maxlength="240" placeholder="${position?'向员工说明岗位用途，最多 240 字':'仅供管理员核对，最多 240 字'}">\n${esc(r?.description)}</textarea></label>
      <p>${position?'岗位显示名称和说明会向已获授权的员工展示，单独填写的派单说明优先。':'部门说明不向员工公开。修改显示名称后，原有派单范围不变。'}</p>
      </div>`,'保存'+type,data=>{
      const id=r?.id??data.get('id').trim(),name=data.get('name').trim(),description=data.get('description').trim();
      const unit=position?r?.department??JSON.parse(data.get('department')):undefined;
      if(!id||!name||[id,name,description].some(s=>!s.isWellFormed()||/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s)))
        throw Error('请填写标识和显示名称，并移除换行或不可见字符。');
      if(position&&(!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id)||['constructor','prototype'].includes(id)))
        throw Error('岗位 ID 需以字母或数字开头，可含下划线和短横线，最多 64 位。');
      if(!editing&&identity(id,unit))throw Error('该'+idLabel+'已存在，请在目录中登记、编辑或恢复。');
      return write(position?'positions':'departments',{id,name,description,archived:false,revision:r?.revision??0,
        ...(position?{department:unit}:{})},type+'已保存');
    });
    if(position&&!editing&&defaultTeam!==undefined)editForm.elements.department.value=JSON.stringify(defaultTeam);
  }
  function archive(r){
    const position=r.department!==undefined,type=title(position),restore=r.archived;
    const linked=!restore&&(r.users.length||(position?r.targets.length:r.nodes.length||r.positions.length));
    const inactive=restore&&position&&department(r.department)?.archived;
    const note=inactive?'请先恢复所属部门。':linked?position?'请先移除员工的岗位授权和已分配的智能体。':
      '请先核对本部门的用户、设备和未归档岗位，解除关联后再归档。':
      restore?'恢复后可重新关联'+(position?'员工和智能体。':'用户、设备和岗位。'):'归档后不能再选择此'+type+'。可在目录中恢复。';
    const verb=restore?'恢复':'归档';
    edit(verb+type,`<div class="orgDialog" id="orgArchive">${summary(r)}<p>${note}</p>
      ${r.documents?`<p class="orgCaution">${r.documents} 份部门资料将保留。恢复后本部门员工仍可查阅。</p>`:''}
      </div>`,'确认'+verb,linked||inactive?null:()=>write(position?'positions':'departments',
      {id:r.id,name:r.name||r.id,description:r.description||'',archived:!restore,revision:r.revision,...(position?{department:r.department}:{})},type+'已'+verb));
  }

  function associations(r,field){
    const titles={users:'关联用户',nodes:'关联设备',positions:'部门岗位',targets:'任职智能体'};
    const users=new Map(pool.users.map(u=>[u.id,u]));
    const nodes=new Map(pool.nodes.map(n=>[n.id,n]));
    function item(value){
      if(field==='users'){
        const user=users.get(value);
        return `<li><div><b>${esc(agentWithId(user?.displayName,value))}</b><small>${esc(roles[user?.role]||'账号信息待核对')}</small></div>
          ${user?.role==='employee'&&canManageAccount(user)?`<button type="button" data-org="scope" data-user="${esc(value)}">修改范围</button>`:''}</li>`;
      }
      if(field==='positions'){
        const p=identity(value,r.id);
        if(!p)return `<li>${esc(value)}</li>`;
        return `<li ${rowKey(p)}><div><b>${esc(display(p))}</b><small>${p.archived?'已归档':p.targets.length+' 个智能体'}</small></div>
          ${p.archived?'':action('assign','分配智能体')}</li>`;
      }
      const {node,agent}=field==='nodes'?{node:value}:value;
      const n=nodes.get(node),a=agent&&n?.machine?.agents?.find(a=>a.id===agent);
      const name=agentWithId(n?.name,node);
      return `<li><div><b>${esc(agent?agentWithId(a?.name,agent):name)}</b>
        <small>${esc(agent?name:n?.online?'在线':'离线')}</small></div>
        ${!n||agent&&!a?'<small>待核对</small>':`<a href="#nodes/${esc(node)}${agent?'/agents/'+esc(agent):''}">查看详情 ${icon('next')}</a>`}</li>`;
    }
    const values=r[field];
    info(titles[field]+' · '+values.length,`<div class="orgDialog" id="orgLinks" ${rowKey(r)}>${summary(r)}
      ${values.length?`<ul class="orgLinked">${values.map(item).join('')}</ul>`:`<p>暂无${titles[field]}。</p>`}
      ${field==='positions'&&!r.archived?action('newPosition','新建岗位'):''}
      ${field==='targets'&&!r.archived?action('assign','分配智能体'):''}</div>`);
  }

  async function assign(r){
    const {id,department}=r;
    info('分配智能体','<p id="orgLoading" role="status">正在读取本部门的智能体和已有岗位…</p>');
    const loading=$('#orgLoading');
    const current=()=>loading.isConnected&&editor.open&&live();
    try{
      const data=await request('organization/positions/targets?'+new URLSearchParams({department,id}));
      if(!current())return;
      if(!writable()||data.id!==id||data.department!==department||!Array.isArray(data.users)||!data.version||
        !Array.isArray(data.agents))throw Error('无法确认岗位和智能体范围。');
      pick(r,data);
    }catch(err){if(current())conflict(err.status?err.message:'没有读到完整的智能体清单。');}
  }

  // A target is always a (Mac, Agent) pair. Search and pagination change
  // visibility only. Existing assignments outside the filter survive the write.
  const targetLabel=a=>`<div><strong>${esc(agentWithId(a.agentName,a.agent))}</strong>
    <small>${esc(agentWithId(a.nodeName,a.node))}</small></div>`;
  function pick(r,data){
    const {agents,users}=data;
    const selected=new Set(agents.filter(a=>a.selected));
    const added=()=>agents.filter(a=>!a.selected&&selected.has(a));
    const removed=()=>agents.filter(a=>a.selected&&!selected.has(a));
    let query='',only=false,limit=40,scope='';
    function choose(){
      edit('分配智能体',`<div class="orgDialog" id="orgPick">${summary(r)}
        <p>可选择多台 Mac。分配岗位不会改变本机授权、暂停状态或并发上限。</p>
        <div class="orgSearch"><label class="find">${icon('searchIcon')}<input id="orgQuery" type="search" aria-label="搜索设备或智能体"
          placeholder="搜索名称或 ID" value="${esc(query)}"></label>
          <label class="tick"><input id="orgOnly" type="checkbox" ${only?'checked':''}>只看已选</label></div>
        <select id="orgAvailability" aria-label="按任职智能体状态筛选">
          <option value="">全部接单范围</option><option value="in">接单范围内</option>
          <option value="out">未参与接单</option><option value="missing">已移除的智能体</option>
        </select>
        <div class="orgSelection"><strong role="status" id="orgCount"></strong>
          <button class="simple" type="button" id="orgSelect"></button></div>
        <div id="orgCandidates"></div>
        <p class="orgCaution" id="orgChanges" role="status"></p></div>`,'预览调整',()=>{
          if(!added().length&&!removed().length)throw Error('请先调整本岗位的智能体。');
          review();
          return false;
        });
      const box=$('#orgCandidates'),toggle=$('#orgSelect'),availability=$('#orgAvailability');
      availability.value=scope;
      const filter=()=>{
        const word=query.trim().toLowerCase();
        return agents.filter(a=>(!scope||scope===(a.missing?'missing':a.available?'in':'out'))&&(!only||selected.has(a))&&(!word||
          [a.agentName,a.nodeName,a.agent,a.node].some(v=>v?.toLowerCase().includes(word))));
      };
      function counts(){
        const visible=filter(),canAdd=visible.some(a=>!a.missing&&!selected.has(a));
        const hidden=selected.size-visible.filter(a=>selected.has(a)).length;
        $('#orgCount').textContent=`已选 ${selected.size} / ${agents.length}`+(hidden?' · 筛选外已选 '+hidden:'');
        toggle.textContent=`${canAdd?'全选':'移除'}匹配项（${visible.filter(a=>canAdd?!a.missing:selected.has(a)).length}）`;
        toggle.disabled=!canAdd&&!visible.some(a=>selected.has(a));
        const additions=added().length,losses=removed().length;
        $('#save').disabled=!(additions||losses);
        $('#orgChanges').textContent=`新增 ${additions}，移除 ${losses}。${users.length} 名员工已获此岗位授权。`;
      }
      function draw(reset=true){
        const rows=filter();
        const list=rows.slice(0,limit).map(a=>`<label class="orgOption"><input class="pick" type="checkbox"
          data-node="${esc(a.node)}" data-agent="${esc(a.agent)}" ${selected.has(a)?'checked':''} ${a.missing&&!a.selected?'disabled':''}>
          ${targetLabel(a)}<small>${a.missing?'已移除 · 仅可取消':a.available?'接单范围内':'未参与接单'}</small></label>`);
        box.innerHTML=list.join('')+(rows.length>limit?'<button type="button" class="simple orgMore" id="orgNext">显示更多</button>':'')||
          `<p class="orgBlank">${agents.length?'没有匹配项，请调整筛选条件。':'请先将已接入的设备分配到此部门，并等待智能体上报。'}</p>`;
        if(reset)box.scrollTop=0;
        if($('#orgNext'))$('#orgNext').onclick=()=>{limit+=40;draw(false);};
        for(const [i,input] of [...box.querySelectorAll('input')].entries()){
          input.onchange=()=>{
            if(input.checked)selected.add(rows[i]);else selected.delete(rows[i]);
            if(only)draw(false);else counts();
          };
        }
        counts();
      }
      $('#orgQuery').oninput=e=>{query=e.target.value;limit=40;draw();};
      availability.onchange=()=>{scope=availability.value;limit=40;draw();};
      $('#orgQuery').onkeydown=e=>{if(e.key==='Enter')e.preventDefault();};
      $('#orgOnly').onchange=e=>{only=e.target.checked;limit=40;draw();};
      toggle.onclick=()=>{
        const rows=filter(),add=rows.some(a=>!a.missing&&!selected.has(a));
        for(const a of rows){
          if(!add)selected.delete(a);
          else if(!a.missing)selected.add(a);
        }
        draw(false);
      };
      draw();
    }
    function review(){
      const differences=(label,arr)=>arr.length?`<h3>${label} · ${arr.length}</h3>
        <ul class="orgLinked">${arr.map(a=>`<li>${targetLabel(a)}</li>`).join('')}</ul>`:'';
      const targets=agents.filter(a=>selected.has(a)).map(({node,agent})=>({node,agent}));
      const payload={id:r.id,department:r.department,version:data.version,targets};
      edit('核对任职变化',`<div class="orgDialog" id="orgReview">
        ${summary(r)}<div class="orgSelection"><strong>调整后共 ${targets.length} 个智能体</strong>
          <button type="button" id="orgBack" class="simple">返回修改</button></div>
        ${differences('新增',added())}${differences('移除',removed())}
        <p>已授权员工（${users.length}）${users.length?esc(users.join('、')):'暂无'}</p>
        <p class="orgCaution">${!agents.some(a=>a.available&&selected.has(a))?'调整后暂无任职智能体参与接单，新任务可能持续排队。':
          '已授权员工的排队任务和后续派单将按调整后的范围匹配。'}已领取的任务继续执行，其他岗位保留。</p>
        <label class="tick"><input type="checkbox" id="orgConsent" required>已核对设备、智能体和受影响员工</label>
        </div>`,'确认分配',()=>write('positions/targets',payload,'岗位分配已更新'));
      $('#orgBack').onclick=()=>{if(!submitting)choose();};
      $('#save').disabled=true;
      $('#orgConsent').onchange=e=>{$('#save').disabled=!e.target.checked;};
    }
    choose();
  }

  document.addEventListener('change',e=>{
    if(!e.target.matches('#orgDepartment,#orgState,#orgCoverage')||!live())return;
    $('#orgRows').dataset.limit='24';
    render();
    document.getElementById(e.target.id)?.focus({preventScroll:true});
  });
  document.addEventListener('click',e=>{
    const trigger=e.target.closest('#orgPage [data-org],.orgDialog [data-org]');
    if(!trigger||!live()||submitting)return;
    const verb=trigger.dataset.org,position=$('#orgPage')?.dataset.section==='positions';
    if(verb==='reload'){editor.close();return refresh();}
    if(verb==='more'){$('#orgRows').dataset.limit=String(24+Number($('#orgRows').dataset.limit));return render();}
    if(!writable())return toast('同步中断，请在恢复连接后重新核对。');
    if(verb==='blueprints')return openBlueprints();
    if(verb==='new')return form(position,null,$('#orgDepartment')?.value?JSON.parse($('#orgDepartment').value):undefined);
    if(verb==='scope')return userEditor(trigger.dataset.user);
    const key=trigger.closest('[data-org-id]')?.dataset;
    const r=key&&identity(key.orgId,key.orgDepartment);
    if(!r)return conflict('关联信息已变化。');
    if(verb==='edit')return form(position,r);
    if(verb==='newPosition')return form(true,null,r.id);
    if(verb==='archive')return archive(r);
    if(verb==='assign')return assign(r);
    associations(r,verb);
  });
  return {list};
})();

// Query only on explicit inspection. Do not put departed employees in state
// polls, quick search, or the list of selectable grants.
function openInactiveUsers(){
  if(page!=='users'||!isAdmin()||pool.demo||!pool.organization)return;
  const owner=activeToken;
  info('停用记录',`<div class="orgDialog" id="orgInactive">
    <p>含调岗前的旧账号。停用的 ID 不可复用。可在操作日志的审计记录中核对经办人。</p>
    <div class="orgSearch"><input type="search" maxlength="64" aria-label="搜索停用记录" placeholder="用户 ID、姓名或部门标识" autocomplete="off">
      <button type="button">查询</button></div>
    <div aria-live="polite" id="inactiveRows"></div></div>`);
  const panel=$('#orgInactive'),input=panel.querySelector('input'),rows=$('#inactiveRows');
  let seq=0;
  const current=id=>id===seq&&panel.isConnected&&editor.open&&page==='users'&&pool&&isAdmin()&&owner===activeToken;
  async function load(page,q){
    const id=++seq;
    rows.textContent='正在查询…';
    try{
      const data=await request('users/inactive/list',{page,q});
      if(!current(id))return;
      const names=memberNames();
      rows.innerHTML=`<div class="orgSelection"><small>共 ${data.total} 条 · 第 ${data.page} / ${data.pages} 页</small>
        <div class="orgTools"><button type="button" data-offset="-1" ${data.page===1?'disabled':''}>上一页</button>
        <button type="button" data-offset="1" ${data.page===data.pages?'disabled':''}>下一页</button></div></div>
        ${data.total?`<ul class="orgLinked">${data.items.map(item=>`<li><div><strong>${esc(agentWithId(item.displayName,item.id))}</strong>
          <small>${esc(roles[item.role])} · ${esc(names.department(item.department)||'未指定部门')}</small>
          <small>停用于 ${esc(new Date(item.revokedAt).toLocaleString('zh-CN'))}</small></div></li>`).join('')}</ul>`:'<p>暂无匹配的停用记录。</p>'}`;
      for(const b of rows.querySelectorAll('[data-offset]'))b.onclick=()=>load(data.page+Number(b.dataset.offset),q);
    }catch(error){if(current(id))rows.textContent=error.message||'查询失败，请重试';}
  }
  const search=()=>load(1,input.value.trim());
  input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();search();}};
  panel.querySelector('button').onclick=search;
  search();
}
