'use strict';

function usersPage(){
  const rows=pool.users.filter(u=>statusMatch(u.role)&&match(u.id,u.department,...u.agents,...(u.roles||[])));
  const hint=pool.demo?'演示环境可按部门查看智能体和岗位，不签发令牌或修改授权。':
    '员工只能向本部门派单。令牌遗失可直接换发。停用前请核对未完成的工作，停用后无法恢复账号。';
  const targets=(label,ids)=>ids.length?`<div><small>${label}</small>${esc(ids.slice(0,3).join('、'))}${ids.length>3?' 等 '+ids.length+' 项':''}</div>`:'';
  if(!rows.length){
    if(pool.users.length)return empty('暂无匹配的用户');
    return `<div class="panel memberWelcome">${icon('people')}<h2>${pool.demo?'查看部门派单范围':'为团队分配派单权限'}</h2>
      <p>${hint}</p><p>${pool.demo?'选择「查看派单目标」浏览模拟设备。':'选择「添加用户」，为每位员工指定部门、智能体或岗位。'}</p></div>`;
  }
  return `<p class="hint">${hint}</p><div class="records panel users">${rows.map(u=>`
    <div class="record">
      <div class="memberAccount"><span aria-hidden="true">${esc(u.id[0].toUpperCase())}</span>
        <div><strong>${esc(u.id)}</strong><p>${esc(roles[u.role])}</p></div></div>
      <div><p>所属部门</p>${esc(u.department||'未指定')}</div>
      <div class="memberGrants">${u.role==='employee'?targets('智能体',u.agents)+targets('岗位',u.roles||[]):
        u.role==='viewer'?'只读':'全部部门'}</div>
      <div class="tools">${u.role==='employee'&&isAdmin()?action('memberPreflight',u.id,'派单预检'):''}
        ${canManageAccount(u)?(u.role==='employee'?button('memberScope',u.id,'修改范围','memberChange'):'')+
        action('rotateUser',u.id,'换发令牌')+action('revokeUser',u.id,'停用'):''}</div>
    </div>`).join('')}</div>`;
}

function memberIdentity(user){
  return `<div class="memberAccount memberIdentity"><span aria-hidden="true">${esc(user.id[0].toUpperCase())}</span>
    <div><strong>${esc(user.id)}</strong><p>${esc(user.department)} · 员工</p></div><small>保留原令牌</small></div>`;
}

// Collapse the same ID on different Macs within one department only. A role is
// a separate grant, even if its name also appears among the concrete agents.
function memberCatalog(nodes,department){
  const maps={agents:new Map(),roles:new Map()};
  for(const n of nodes){
    if(n.department!==department)continue;
    const roster=new Map((n.machine?.agents||[]).map(a=>[a.id,a]));
    for(const agent of n.agents){
      const a=roster.get(agent);
      const level=!n.online||!n.ready||n.paused||n.maintenance?0:
        n.active>=n.slots||(a && a.active>=(a.policy?.limit??64))?1:2;
      const attach=(map,id)=>{
        if(!map.has(id))map.set(id,{id,macs:new Set(),members:new Set(),level:0});
        const item=map.get(id);
        item.macs.add(n.id);
        item.members.add(agent);
        item.level=Math.max(item.level,level);
      };
      attach(maps.agents,agent);
      for(const role of a?.policy?.roles||[])attach(maps.roles,role);
    }
  }
  return maps;
}

function userEditor(id,draft){
  if(!pool || !isAdmin() || page!=='users')return;
  const current=id && pool.users.find(u=>u.id===id && u.role==='employee');
  if(id && !current)return toast('员工账号已停用，请刷新用户列表。');
  const demo=pool.demo,adding=!id&&!demo;
  const registered=pool.registeredNodes && new Set(pool.registeredNodes);
  const nodes=pool.nodes.filter(n=>!registered || registered.has(n.id));
  const departments=[...new Set(nodes.map(n=>n.department).filter(Boolean))].sort();
  const roleOptions={employee:'员工',viewer:'只读用户',operator:'运维员'};
  if(pool.user.id==='admin')roleOptions.admin='管理员';
  const initial=draft||current;
  const header=demo?`<label>浏览部门<select name="department">${selectItems(departments)}
    ${!departments.length||nodes.some(n=>!n.department)?option('','未设置部门 · 仅演示'):''}</select></label>
    <p>只读预览。正式环境需为员工和执行机设置相同的部门。</p>`:
    current?memberIdentity(current):`<div class="pair">
    <label>用户 ID<input name="id" required maxlength="64" placeholder="例如 lin-01" spellcheck="false" autocapitalize="none"></label>
    <label>账号角色<select name="role">${options(roleOptions)}</select></label></div>
    <label>所属部门<input name="department" list="memberTeams" maxlength="64" placeholder="选择或输入设备所在部门"></label>
    <datalist id="memberTeams">${selectItems(departments)}</datalist><p id="roleHelp"></p>`;
  const manual=(key,label)=>`<label>${label} ID<input name="${key}" autocomplete="off" autocapitalize="none"
    placeholder="可手动输入" spellcheck="false" value="${esc(initial?.[key]?.join(', '))}"></label>`;
  edit(demo?'部门派单目标':current?'修改派单范围':'添加用户',`<div id="memberForm">
    ${header}
    <div id="memberPicker">
      <div class="memberHead"><strong>本部门派单目标</strong><small id="memberCount" role="status"></small></div>
      <p>同名智能体可由多台 Mac 执行。按岗位派单时，系统在本部门内自动匹配智能体。状态为打开时的记录。</p>
      <div class="memberFilters">
        <div class="memberTabs" role="group" aria-label="派单类型">
          <button type="button" data-kind="agents">智能体 <span></span></button>
          <button type="button" data-kind="roles">岗位 <span></span></button>
        </div>
        <div class="find">${icon('searchIcon')}<input id="memberQuery" aria-label="搜索智能体、岗位或 Mac ID" type="search"
          placeholder="搜索 ID 或 Mac" autocapitalize="none" spellcheck="false"></div>
      </div>
      <div id="memberChoices"></div>
      ${demo?'':`<div class="pair memberManual">${manual('agents','智能体')}${manual('roles','岗位')}</div>
      <p id="memberTip" role="status"></p>
      ${adding?'<div id="memberSummary" hidden></div>':''}`}
    </div>
    ${adding?'<p>访问令牌仅显示一次，请通过安全渠道分发。</p>':''}
  </div>`,current?'预览变更':'创建并显示令牌',demo?null:submit);
  const root=$('#memberForm'),fields=editForm.elements,query=$('#memberQuery'),choices=$('#memberChoices');
  const department=()=>current?current.department:fields.department.value.trim();
  const live=()=>root.isConnected && editor.open && page==='users' && isAdmin();
  let kind='agents',catalog,size;
  const selection=()=>({agents:splitIds(fields.agents.value),roles:splitIds(fields.roles.value)});
  const selected=()=>demo?{agents:[],roles:[]}:selection();
  function updateSelection(){
    const target=selected(),n=target.agents.length+target.roles.length;
    $('#memberCount').textContent=demo?'只读':`已选 ${n} 项`;
    if(demo)return;
    for(const b of choices.querySelectorAll('[data-target]'))b.setAttribute('aria-pressed',target[kind].includes(b.dataset.target));
    const missing=['agents','roles'].reduce((total,key)=>total+target[key].filter(id=>!catalog[key].has(id)).length,0);
    const tip=$('#memberTip');
    tip.classList.toggle('warning',!!missing);
    tip.textContent=missing?`有 ${missing} 项在本部门暂无匹配。授权后，未来匹配的目标也能接单。`:
      '点击选择或手动输入，多个 ID 用逗号分隔，区分大小写。';
    if(adding){
      const summary=$('#memberSummary');
      summary.hidden=!n;
      summary.textContent=`授权预览　${department()||'待选部门'} · ${target.agents.length} 个智能体 · ${target.roles.length} 个岗位`;
    }
  }
  function draw(more=false){
    size=more?size+20:20;
    const term=query.value.trim().toLowerCase();
    const matches=[...catalog[kind].values()].filter(r=>!term||
      [r.id,...r.macs,...r.members].some(v=>v.toLowerCase().includes(term)));
    for(const b of root.querySelectorAll('[data-kind]')){
      b.setAttribute('aria-pressed',b.dataset.kind===kind);
      b.querySelector('span').textContent=catalog[b.dataset.kind].size;
    }
    const row=item=>{
      const detail=kind==='agents'?[...item.macs]:[...item.members];
      const hint=detail.slice(0,2).join('、')+(detail.length>2?' 等 '+detail.length+(kind==='agents'?' 台':' 个'):'');
      const name=demo?'div':'button';
      return `<${name} class="memberOption" ${demo?'':'type="button" data-target="'+esc(item.id)+'"'}>
        ${demo?'':'<span class="memberTick">'+icon('check')+'</span>'}
        <span class="memberLabel"><strong>${esc(item.id)}</strong><small>${esc(hint)}</small></span>
        <small class="memberStatus status${item.level}"><i class="dot"></i>${['暂不可用','繁忙','可接单'][item.level]}</small>
      </${name}>`;
    };
    choices.innerHTML=matches.length?matches.slice(0,size).map(row).join('')+
      (matches.length>size?`<button type="button" class="simple" id="memberMore">显示更多 · 还有 ${matches.length-size} 项</button>`:''):
      `<p>${!department()&&!demo?'请先填写所属部门。':term?'未找到匹配的 ID，请调整搜索条件。':
        '本部门暂无'+(kind==='agents'?'智能体':'岗位')+'。'+(demo?'':'可在下方手动填写。')}</p>`;
    if(!more)choices.scrollTop=0;
    updateSelection();
  }
  function load(){
    catalog=memberCatalog(nodes,department());
    draw();
  }
  root.addEventListener('input',e=>{
    if(e.target!==query)$('#editError').textContent='';
  });
  if(adding){
    const role=fields.role;
    role.onchange=()=>{
      const employee=role.value==='employee';
      $('#memberPicker').hidden=!employee;
      fields.department.required=employee;
      $('#roleHelp').textContent={
        employee:'员工可查看自己的任务和部门资料。请选择至少一个智能体或岗位。',
        viewer:'只读，无法查阅任务正文、执行结果和资料。',
        operator:'可管理任务、查看各部门资料及申请设备运维。',
        admin:'可维护设备，审批操作及管理业务用户。'
      }[role.value];
    };
    role.onchange();
  }
  if(!current)fields.department.oninput=load;
  for(const b of root.querySelectorAll('[data-kind]'))b.onclick=()=>{kind=b.dataset.kind;query.value='';draw();};
  query.oninput=()=>draw();
  query.onkeydown=e=>{if(e.key==='Enter')e.preventDefault();};
  if(!demo)fields.agents.oninput=fields.roles.oninput=updateSelection;
  choices.onclick=e=>{
    if(e.target.closest('#memberMore'))return draw(true);
    const target=e.target.closest('[data-target]');
    if(!target||demo)return;
    const ids=new Set(selection()[kind]),id=target.dataset.target;
    if(!ids.delete(id))ids.add(id);
    fields[kind].value=[...ids].join(', ');
    $('#editError').textContent='';
    updateSelection();
  };
  load();

  async function submit(data){
    const employee=!!current||data.get('role')==='employee';
    const target=employee?selection():{agents:[],roles:[]};
    if(employee){
      if(!department())throw Error('请填写员工所属部门。');
      if(!target.agents.length&&!target.roles.length)throw Error('请选择或填写至少一个智能体或岗位。');
      if([target.agents,target.roles].some(ids=>ids.length>256||ids.some(v=>!/^[A-Za-z0-9][\w-]{0,63}$/.test(v)))||
        target.roles.some(v=>['constructor','prototype'].includes(v)))throw Error('智能体和岗位各限 256 项。ID 以字母或数字开头，可含短横线和下划线，最多 64 位。');
    }
    if(current&&['agents','roles'].every(k=>current[k].length===target[k].length&&current[k].every(v=>target[k].includes(v))))
      throw Error('派单范围没有变化，请先调整智能体或岗位。');
    root.inert=true;
    try{
      if(adding){
        const id=data.get('id').trim(),role=data.get('role');
        if(role==='admin'&&!confirm('确定授予 '+id+' 管理权限吗？'))return;
        const ticket=personalTokenTicket();
        const result=await request('users',{id,role,department:department(),...target});
        if(live())showPersonalToken(id,result,ticket,false);
      }else{
        const changes={...target,revision:current.revision};
        const preview=await request(endpoint('users',id,'scope/preview'),changes);
        if(live())memberReview(current,changes,preview);
      }
    }catch(e){
      if(!live())return;
      if(current && [409,404].includes(e.status))return memberConflict(current,target,e);
      if(!e.status||e.status>=500){
        if(adding)return info('创建结果待核对','<p>没有收到创建确认。请刷新用户列表，核对账号和角色。若已创建但令牌未保存，可在该账号旁选择「换发令牌」。</p>');
        throw Error('预览未完成，未保存变更。请检查连接后重新预览。');
      }
      throw e;
    }finally{root.inert=false;}
  }
}

function memberConflict(user,target,error){
  const uncertain=!error.status||error.status>=500;
  info(uncertain?'保存结果待核对':'变更未保存',`<div id="memberConflict">${memberIdentity(user)}
    <p>${uncertain?'没有收到保存确认，请读取最新范围后核对。不会自动重复提交。':esc(error.message)}</p>
    <button type="button" id="memberReload">读取最新范围</button></div>`);
  const button=$('#memberReload');
  button.onclick=async()=>{
    if(submitting)return;
    button.disabled=true;
    await refresh(false);
    if(!button.isConnected||!editor.open)return;
    button.disabled=false;
    if(!$('#warning').hidden){$('#editError').textContent='暂时无法更新，请检查网络连接。';return;}
    const latest=pool.users.find(row=>row.id===user.id);
    if(!latest){editor.close();return toast('该员工账号已停用。');}
    userEditor(user.id,!uncertain&&latest.revision===user.revision?target:null);
  };
}

function memberReview(user,changes,preview){
  const {added,removed,impact,confirmation}=preview;
  const changeset=(label,group,kind)=>{
    if(!group.roles.length&&!group.agents.length)return '';
    const tags=(ids,name)=>ids.length?`<div><small>${name}</small><span>${esc(ids.join('、'))}</span></div>`:'';
    return `<div class="memberDelta ${kind}"><strong>${label}</strong>
      ${tags(group.agents,'智能体')}${tags(group.roles,'岗位')}</div>`;
  };
  const effect=(key,title,text)=>`<div data-impact="${key}"><strong>${impact[key]}</strong>
    <span>${title}</span><small>${text}</small></div>`;
  edit('核对权限变更',`<div id="memberReview">
    ${memberIdentity(user)}
    <div class="memberHead"><strong>派单范围</strong><button class="simple" type="button" id="memberBack">返回修改</button></div>
    ${changeset('新增',added,'memberAdded')}${changeset('移除',removed,'memberRemoved')}
    <div class="memberHead"><strong>移除授权的影响</strong></div>
    <div class="memberImpacts">${effect('queued','排队任务','将取消')}${effect('running','运行任务','继续执行')}${effect('schedules','定时计划','将暂停')}</div>
    <p>仅统计失去授权的任务和计划。恢复授权后，已暂停的计划仍需手动恢复。</p>
    <label class="tick"><input type="checkbox" id="memberConfirm" required>我已核对范围与影响</label>
  </div>`,'确认保存',async()=>{
    const root=$('#memberReview');
    root.inert=true;
    try{
      await request(endpoint('users',user.id,'scope'),{...changes,confirmation});
      if(root.isConnected && editor.open)return user.id+' 的派单范围已更新';
    }catch(e){
      if(root.isConnected && editor.open)memberConflict(user,changes,e);
    }
  });
  $('#memberBack').onclick=()=>{if(!submitting)userEditor(user.id,changes);};
  $('#save').disabled=true;
  $('#memberConfirm').onchange=e=>{$('#save').disabled=!e.target.checked;};
  $('#memberReview').tabIndex=-1;
  $('#memberReview').focus({preventScroll:true});
}
