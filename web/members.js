'use strict';

function memberNames(){
  const departments=new Map((pool.organization?.departments||[]).map(row=>[row.id,row]));
  const positions=new Map();
  for(const row of pool.organization?.positions||[]){
    if(!positions.has(row.department))positions.set(row.department,new Map());
    positions.get(row.department).set(row.id,row);
  }
  const label=(item,id)=>agentWithId(item?.name,id)+(item?.archived?' · 已归档':'');
  // One direct grant may dispatch to several different Macs in this department.
  // Use their display names for search, while always showing the actual grant ID.
  let aliases;
  function agent(department,id){
    if(!aliases){
      aliases=new Map();
      for(const node of pool.nodes){
        const active=new Set(node.agents);
        for(const entry of node.machine?.agents||[]){
          if(!active.has(entry.id)||!entry.name||entry.name===entry.id)continue;
          const key=node.department+'/'+entry.id;
          if(!aliases.has(key))aliases.set(key,new Set());
          aliases.get(key).add(entry.name);
        }
      }
    }
    const names=aliases.get(department+'/'+id);
    return names?agentWithId([...names].join('、'),id):id;
  }
  return {departments,positions,agent,department:id=>label(departments.get(id),id),
    position:(department,id)=>label(positions.get(department)?.get(id),id)};
}

function usersPage(){
  const names=memberNames();
  const team=$('#memberDepartmentFilter')?.value||'',scope=$('#memberScopeFilter')?.value||'';
  const type=u=>u.role!=='employee'?'other':u.agents.length?(u.roles?.length?'mixed':'agent'):'role';
  const rows=pool.users.filter(u=>(!team||team==='='+u.department)&&(!scope||type(u)===scope)&&
    statusMatch(u.role)&&match(u.id,u.displayName,roles[u.role],names.department(u.department),
    ...u.agents.map(id=>names.agent(u.department,id)),...(u.roles||[]).map(id=>names.position(u.department,id))));
  const departments=[...new Set(pool.users.map(u=>u.department))].sort((a,b)=>a.localeCompare(b,'zh-CN'));
  const choice=(value,label,selected)=>`<option value="${esc(value)}" ${value===selected?'selected':''}>${esc(label)}</option>`;
  const filters=pool.demo?'':`<div class="orgFilters" id="memberListFilters">
    <select id="memberDepartmentFilter" aria-label="筛选用户所属部门">${option('','全部部门')}
      ${departments.map(id=>choice('='+id,id?names.department(id):'未指定部门',team)).join('')}
      ${team&&!departments.includes(team.slice(1))?choice(team,'已无用户 · '+(team.slice(1)||'未指定部门'),team):''}
    </select>
    <select id="memberScopeFilter" aria-label="筛选派单授权方式">${option('','全部授权方式')}
      ${Object.entries({agent:'仅智能体',role:'仅岗位',mixed:'智能体和岗位',other:'非员工角色'}).map(([v,s])=>choice(v,s,scope)).join('')}
    </select>
    <small role="status">${rows.length} / ${pool.users.length} 个在用账号</small>
  </div>`;
  const hint=pool.demo?'演示环境可按部门查看智能体和岗位，不签发令牌或修改授权。':
    '修改派单范围可保留原令牌。调岗或变更角色会停用原账号并签发新账号。';
  const targets=(label,ids)=>ids.length?`<div><small>${label}</small>${esc(ids.slice(0,3).join('、'))}${ids.length>3?' 等 '+ids.length+' 项':''}</div>`:'';
  if(!rows.length){
    if(pool.users.length)return filters+empty('暂无匹配的用户，请核对搜索、角色、部门和授权方式。');
    return `<div class="panel memberWelcome">${icon('people')}<h2>${pool.demo?'查看部门派单范围':'为团队分配派单权限'}</h2>
      <p>${hint}</p><p>${pool.demo?'选择「查看派单目标」浏览模拟设备。':'选择「添加用户」，为每位员工指定部门、智能体或岗位。'}</p></div>`;
  }
  return filters+`<p class="hint">${hint}</p><div class="records panel users">${rows.map(u=>`
    <div class="record">
      <div class="memberAccount"><span aria-hidden="true">${esc([...(u.displayName||u.id)][0].toUpperCase())}</span>
        <div><strong>${esc(u.displayName||u.id)}</strong><p>${u.displayName?esc(u.id)+' · ':''}${esc(roles[u.role])}</p>
          ${canManageAccount(u)?action('editProfile',u.id,u.displayName?'修改显示名':'添加显示名'):''}</div></div>
      <div><p>所属部门</p>${esc(names.department(u.department)||'未指定')}</div>
      <div class="memberGrants">${u.role==='employee'?targets('智能体',u.agents.map(id=>names.agent(u.department,id)))+targets('岗位',(u.roles||[]).map(id=>names.position(u.department,id))):
        u.role==='viewer'?'只读':'全部部门'}</div>
      <div class="tools">${u.role==='employee'&&isAdmin()?action('memberPreflight',u.id,'派单预检'):''}
        ${canManageAccount(u)?(u.role==='employee'?button('memberScope',u.id,'修改范围','memberChange'):'')+
        action('transferUser',u.id,'调岗或改角色')+action('rotateUser',u.id,'换发令牌')+action('revokeUser',u.id,'停用'):''}</div>
    </div>`).join('')}</div>`;
}

document.addEventListener('change',event=>{
  const control=event.target;
  if(!control.matches('#memberDepartmentFilter,#memberScopeFilter')||page!=='users'||!pool||pool.demo||!isAdmin())return;
  render();
  document.getElementById(control.id)?.focus({preventScroll:true});
});

function memberIdentity(user,badge='保留原令牌'){
  return `<div class="memberAccount memberIdentity"><span aria-hidden="true">${esc(user.id[0].toUpperCase())}</span>
    <div><strong>${esc(agentWithId(user.displayName,user.id))}</strong><p>${esc(roles[user.role])} · ${esc(memberNames().department(user.department)||'未指定部门')}</p></div><small>${esc(badge)}</small></div>`;
}

function memberNameField(value){
  return `<label>显示名（可选）<input name="displayName" maxlength="64" placeholder="例如 林小夏"
    value="${esc(value)}" autocomplete="off"></label>`;
}

function memberProfile(id){
  if(!pool||page!=='users')return;
  const user=pool.users.find(u=>u.id===id);
  if(!canManageAccount(user))return toast('账号已停用或当前无权管理，请刷新用户列表。');
  const owner=pool.user.id;
  const live=element=>element.isConnected&&editor.open&&page==='users'&&pool?.user?.id===owner&&!pool.demo&&isAdmin();
  edit('编辑用户显示名',`<div id="memberProfile">
    ${memberIdentity(user,'用户 ID 不变')}
    ${memberNameField(user.displayName)}
    <p>仅管理员可在用户列表中查看和搜索。允许重名，权限、历史记录和个人令牌保持不变。留空后仅显示用户 ID。</p>
    ${user.displayName?'<button type="button" id="memberClearName" class="simple">清空显示名</button>':''}
  </div>`,'保存显示名',async data=>{
    if(!live(root))return false;
    const displayName=data.get('displayName').trim();
    if(displayName===user.displayName)throw Error('显示名没有变化。');
    root.inert=true;
    try{
      await request(endpoint('users',id,'profile'),{displayName,revision:user.profileRevision});
      if(live(root))return displayName?'显示名已更新':'显示名已清空';
    }catch(error){
      if(!live(root))return;
      if(error.status===400)throw error;
      const uncertain=!error.status||error.status>=500;
      info(uncertain?'保存结果待核对':'显示名未更新',`<div id="memberConflict">
        <strong>${esc(id)}</strong>
        <p role="alert">${uncertain?'未收到确认，请读取最新显示名后核对。不会自动重复提交。':esc(error.message)}</p>
        <button type="button" id="memberReload">读取最新显示名</button></div>`);
      const button=$('#memberReload');
      button.onclick=async()=>{
        if(submitting||!live(button))return;
        button.disabled=true;
        await refresh(false);
        if(!live(button))return;
        button.disabled=false;
        if(!$('#warning').hidden){$('#editError').textContent='暂时无法更新，请检查网络连接。';return;}
        if(!canManageAccount(pool.users.find(u=>u.id===id))){
          editor.close();
          return toast('该账号已停用或当前无权管理。');
        }
        memberProfile(id);
      };
    }finally{root.inert=false;}
  });
  const root=$('#memberProfile'),field=editForm.elements.displayName,clear=$('#memberClearName');
  const update=()=>{
    $('#editError').textContent='';
    $('#save').disabled=field.value.trim()===user.displayName;
  };
  field.oninput=update;
  if(clear)clear.onclick=()=>{field.value='';field.focus();update();};
  update();
}

// Collapse the same ID on different Macs within one department only. A role is
// a separate grant, even if its name also appears among the concrete agents.
function memberCatalog(nodes,department,positions){
  const maps={agents:new Map(),roles:new Map()};
  const item=id=>({id,names:new Set(),macs:new Set(),members:new Set(),level:0});
  for(const position of positions||[]){
    const row=item(position.id);
    if(position.name)row.names.add(position.name);
    row.archived=position.archived;
    row.description=position.description;
    maps.roles.set(row.id,row);
  }
  for(const n of nodes){
    if(n.department!==department)continue;
    const roster=new Map((n.machine?.agents||[]).map(a=>[a.id,a]));
    for(const agent of n.agents){
      const a=roster.get(agent);
      const level=({ready:2,busy:1})[connectionCapacity(n,agent,a).state]??0;
      const attach=(map,id)=>{
        if(!map.has(id))map.set(id,item(id));
        const match=map.get(id);
        if(map===maps.agents&&a?.name)match.names.add(a.name);
        match.macs.add(agentWithId(n.name,n.id));
        match.members.add(agentWithId(a?.name,agent));
        match.level=Math.max(match.level,level);
      };
      attach(maps.agents,agent);
      for(const role of a?.policy?.roles||[])attach(maps.roles,role);
    }
  }
  return maps;
}

function userEditor(id,draft,transfer=false){
  if(!pool || !isAdmin() || page!=='users')return;
  const source=id && pool.users.find(u=>u.id===id);
  if(id && (!canManageAccount(source)||(!transfer&&source.role!=='employee')))
    return toast('账号已停用或当前无权管理，请刷新用户列表。');
  const current=transfer?null:source;
  const demo=pool.demo,adding=!current&&!demo,owner=pool.user.id;
  const registered=pool.registeredNodes && new Set(pool.registeredNodes);
  const nodes=pool.nodes.filter(n=>!registered || registered.has(n.id));
  const names=memberNames();
  const departments=[...new Set([...nodes.map(n=>n.department),...names.departments.keys()])]
    .filter(id=>id&&!names.departments.get(id)?.archived).sort();
  const departmentOptions=departments.map(id=>option(id,names.department(id))).join('');
  const roleOptions={employee:'员工',viewer:'只读用户',operator:'运维员'};
  if(owner==='admin')roleOptions.admin='管理员';
  const initial=draft||current;
  const header=demo?`<label>浏览部门<select name="department">${departmentOptions}
    ${!departments.length||nodes.some(n=>!n.department)?option('','未设置部门 · 仅演示'):''}</select></label>
    <p>只读预览。正式环境需为员工和执行机设置相同的部门。</p>`:
    current?memberIdentity(current):`${transfer?memberIdentity(source,'原账号')+
      '<p>为同一人变更部门或角色。请使用从未使用过的新 ID，重新选择所需权限。预览不会停用账号。</p>':''}
    <div class="pair">
    <label>${transfer?'新用户':'用户'} ID<input name="id" required maxlength="64" placeholder="例如 lin-01" spellcheck="false" autocapitalize="none" value="${esc(draft?.id)}"></label>
    <label>账号角色<select name="role">${options(roleOptions)}</select></label></div>
    ${memberNameField(draft?draft.displayName:source?.displayName)}
    <div class="${departments.length?'pair memberDepartment':''}">
      ${departments.length?`<label>从目录选择<select id="memberTeamsPicker">
        ${option('','手动填写部门 ID')}${departmentOptions}</select></label>`:''}
      <label>所属部门 ID<input name="department" list="memberTeams" maxlength="64" placeholder="可手动输入" value="${esc(draft?.department??source?.department)}"></label>
    </div>
    <datalist id="memberTeams">${departmentOptions}</datalist><p id="roleHelp"></p>`;
  const manual=(key,label)=>`<label>${label} ID<input name="${key}" autocomplete="off" autocapitalize="none"
    placeholder="可手动输入" spellcheck="false" value="${esc(initial?.[key]?.join(', '))}"></label>`;
  edit(demo?'部门派单目标':transfer?'调岗或变更角色':current?'修改派单范围':'添加用户',`<div id="memberForm">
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
          placeholder="搜索名称、ID 或 Mac" autocapitalize="none" spellcheck="false"></div>
      </div>
      <div class="memberChoiceFilter">
        <select id="memberShow" aria-label="筛选派单目标">
          <option value="">全部目标</option>${demo?'':'<option value="selected">已选目录项</option>'}
          <option value="ready">可接单</option><option value="busy">繁忙</option><option value="empty">暂无匹配设备</option>
        </select>
        <small id="memberMatches" role="status"></small>
      </div>
      <div id="memberChoices"></div>
      ${demo?'':`<div class="pair memberManual">${manual('agents','智能体')}${manual('roles','岗位')}</div>
      <p id="memberTip" role="status"></p>
      ${adding?'<div id="memberSummary" hidden></div>':''}`}
    </div>
    ${adding?'<p>访问令牌仅显示一次，请通过安全渠道分发。</p>':''}
  </div>`,transfer?'预览转岗影响':current?'预览变更':'创建并显示令牌',demo?null:submit);
  const root=$('#memberForm'),fields=editForm.elements,query=$('#memberQuery'),choices=$('#memberChoices');
  const show=$('#memberShow'),department=()=>current?current.department:fields.department.value.trim();
  const live=()=>root.isConnected && editor.open && page==='users' && pool?.user?.id===owner && isAdmin();
  let kind='agents',catalog,size;
  const selection=()=>({agents:splitIds(fields.agents.value),roles:splitIds(fields.roles.value)});
  const selected=()=>demo?{agents:[],roles:[]}:selection();
  function updateSelection(){
    const target=selected(),n=target.agents.length+target.roles.length;
    $('#memberCount').textContent=demo?'只读':`已选 ${n} 项`;
    if(demo)return;
    for(const b of choices.querySelectorAll('[data-target]')){
      const checked=target[kind].includes(b.dataset.target);
      b.setAttribute('aria-pressed',checked);
      b.disabled=!!catalog[kind].get(b.dataset.target)?.archived&&!checked;
    }
    const missing=['agents','roles'].reduce((total,key)=>total+target[key].filter(id=>!catalog[key].get(id)?.macs.size).length,0);
    const tip=$('#memberTip');
    tip.classList.toggle('warning',!!missing);
    tip.textContent=missing?`有 ${missing} 项在本部门暂无匹配。授权后，未来匹配的目标也能接单。`:
      '点击选择或手动输入，多个 ID 用逗号分隔，区分大小写。';
    if(adding){
      const summary=$('#memberSummary');
      summary.hidden=!n;
      summary.textContent=`授权预览　${names.department(department())||'待选部门'} · ${target.agents.length} 个智能体 · ${target.roles.length} 个岗位`;
    }
  }
  function draw(more=false,retain=false){
    if(!retain)size=more?size+20:20;
    const term=query.value.trim().toLowerCase();
    const picked=new Set(selected()[kind]);
    const matches=[...catalog[kind].values()].filter(r=>{
      if(show.value==='selected'&&!picked.has(r.id)||show.value==='empty'&&r.macs.size||
        show.value==='ready'&&(r.level!==2||r.archived)||show.value==='busy'&&(r.level!==1||r.archived))return false;
      return !term||[r.id,...r.names,...r.macs,...r.members,r.description||''].some(v=>v.toLowerCase().includes(term));
    });
    $('#memberMatches').textContent='匹配 '+matches.length+' / '+catalog[kind].size+' 项';
    for(const b of root.querySelectorAll('[data-kind]')){
      b.setAttribute('aria-pressed',b.dataset.kind===kind);
      b.querySelector('span').textContent=catalog[b.dataset.kind].size;
    }
    const row=item=>{
      const firstTwo=items=>[...items].slice(0,2).join('、')+(items.size>2?' 等':'');
      const title=agentWithId(firstTwo(item.names),item.id);
      const devices=item.macs.size?item.macs.size+' 台 Mac · '+firstTwo(item.macs):'暂无匹配设备';
      const hint=(kind==='roles'&&item.members.size?firstTwo(item.members)+' · ':'')+devices;
      const name=demo?'div':'button';
      return `<${name} class="memberOption" ${demo?'':'type="button" data-target="'+esc(item.id)+'"'}>
        ${demo?'':'<span class="memberTick">'+icon('check')+'</span>'}
        <span class="memberLabel"><strong>${esc(title)}</strong>
          ${item.description?'<small>'+esc(item.description)+'</small>':''}<small>${esc(hint)}</small></span>
        <small class="memberStatus status${item.level}"><i class="dot"></i>${item.archived?'已归档':['暂不可用','繁忙','可接单'][item.level]}</small>
      </${name}>`;
    };
    choices.innerHTML=matches.length?matches.slice(0,size).map(row).join('')+
      (matches.length>size?`<button type="button" class="simple" id="memberMore">显示更多 · 还有 ${matches.length-size} 项</button>`:''):
      `<p>${!department()&&!demo?'请先填写所属部门。':term||show.value?'未找到匹配的目录项，请调整筛选条件。':
        '本部门暂无'+(kind==='agents'?'智能体':'岗位')+'。'+(demo?'':'可在下方手动填写。')}</p>`;
    if(!more&&!retain)choices.scrollTop=0;
    updateSelection();
  }
  let selectedDepartment=department();
  function load(){
    const next=department();
    const team=$('#memberTeamsPicker');
    if(team)team.value=departments.includes(next)?next:'';
    if(next!==selectedDepartment){
      query.value=show.value='';
      if(!demo)fields.agents.value=fields.roles.value='';
      selectedDepartment=next;
    }
    catalog=memberCatalog(nodes,next,names.positions.get(next)?.values());
    draw();
  }
  root.addEventListener('input',e=>{
    if(e.target!==query)$('#editError').textContent='';
  });
  if(adding){
    const role=fields.role,team=$('#memberTeamsPicker');
    if(team)team.onchange=()=>{
      fields.department.value=team.value;
      $('#editError').textContent='';
      load();
      if(!team.value)fields.department.focus();
    };
    role.value=draft?.role||source?.role||'employee';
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
  if(!current)fields.department.oninput=fields.department.onchange=load;
  for(const b of root.querySelectorAll('[data-kind]'))b.onclick=()=>{kind=b.dataset.kind;query.value='';draw();};
  query.oninput=show.onchange=()=>draw();
  query.onkeydown=e=>{if(e.key==='Enter')e.preventDefault();};
  const syncSelection=()=>show.value==='selected'?draw(false,true):updateSelection();
  if(!demo)fields.agents.oninput=fields.roles.oninput=syncSelection;
  choices.onclick=e=>{
    if(e.target.closest('#memberMore'))return draw(true);
    const target=e.target.closest('[data-target]');
    if(!target||demo)return;
    const ids=new Set(selection()[kind]),id=target.dataset.target;
    if(!ids.delete(id))ids.add(id);
    fields[kind].value=[...ids].join(', ');
    $('#editError').textContent='';
    syncSelection();
  };
  load();

  async function submit(data){
    if(!live())return false;
    if(department()!==selectedDepartment)load();
    if(adding&&!names.departments.has(department())&&department()&&
       [...names.departments.values()].some(item=>item.name===department()))
      throw Error('你填写的是部门显示名，请从目录选择对应的部门 ID。');
    if(adding&&names.departments.get(department())?.archived)throw Error('该部门已归档，请重新选择。');
    const employee=!!current||data.get('role')==='employee';
    const target=employee?selection():{agents:[],roles:[]};
    if(employee){
      if(!department())throw Error('请填写员工所属部门。');
      if(target.roles.some(id=>catalog.roles.get(id)?.archived&&!current?.roles.includes(id)))throw Error('所选岗位已归档，请移除后再提交。');
      if(!target.agents.length&&!target.roles.length)throw Error('请选择或填写至少一个智能体或岗位。');
      if([target.agents,target.roles].some(ids=>ids.length>256||ids.some(v=>!/^[A-Za-z0-9][\w-]{0,63}$/.test(v)))||
        target.roles.some(v=>['constructor','prototype'].includes(v)))throw Error('智能体和岗位各限 256 项。ID 以字母或数字开头，可含短横线和下划线，最多 64 位。');
    }
    if(current&&['agents','roles'].every(k=>current[k].length===target[k].length&&current[k].every(v=>target[k].includes(v))))
      throw Error('派单范围没有变化，请先调整智能体或岗位。');
    // A local validation error must leave the draft intact. Only an actual
    // request with a lost response warrants the uncertain-outcome dialog.
    const newId=adding?data.get('id').trim():'';
    if(adding){
      if(!/^[A-Za-z0-9][\w-]{0,63}$/.test(newId)||newId.toLowerCase()==='admin')
        throw Error('用户 ID 以字母或数字开头，可含短横线和下划线，最多 64 位，不可使用 admin。');
      if(transfer&&source.id.toLowerCase()===newId.toLowerCase())throw Error('新用户 ID 需与原账号不同。');
      if(pool.users.some(u=>u.id.toLowerCase()===newId.toLowerCase()))throw Error('用户 ID 已在使用。仅修改大小写不能创建独立账号。');
      if(transfer&&source.role===data.get('role')&&source.department===department())
        throw Error('请调整部门或角色。仅修改智能体或岗位时，请使用「修改范围」。');
    }
    root.inert=true;
    try{
      if(adding){
        const id=newId,role=data.get('role'),displayName=data.get('displayName').trim();
        if(transfer){
          const preview=await request(endpoint('users',source.id,'transfer/preview'),{id,displayName,role,department:department(),...target});
          if(live())memberTransferReview({...preview,displayName:source.displayName});
          return;
        }
        if(role==='admin'&&!confirm('确定授予 '+id+' 管理权限吗？'))return false;
        const ticket=personalTokenTicket();
        const result=await request('users',{id,displayName,role,department:department(),...target});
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
        if(adding&&!transfer)return info('创建结果待核对','<p>没有收到创建确认。请刷新用户列表，核对账号和角色。若已创建但令牌未保存，可在该账号旁选择「换发令牌」。</p>');
        throw Error('预览未完成，未保存变更。请检查连接后重新预览。');
      }
      throw e;
    }finally{root.inert=false;}
  }
}

function memberTransferReview(preview){
  const {id,version,confirmation,impact,next}=preview;
  if(!canManageAccount(preview)||!next||!Object.hasOwn(roles,next.role)||!Number.isSafeInteger(version)||!confirmation)
    throw Error('账号信息不完整');
  const owner=pool.user.id,names=memberNames();
  const authority={
    admin:'新账号拥有全局管理权限，可管理所有部门、设备和业务用户。',
    operator:'新账号可管理全局任务、查看各部门资料及申请设备运维。',
    viewer:'只读，无法查阅任务正文、执行结果和资料。',
    employee:'仅可查看本人任务和所属部门资料，按下方范围派单。'
  }[next.role];
  const grant=(label,values)=>values.length?`<p>${label}　${esc(values.join('、'))}</p>`:'';
  const live=root=>root.isConnected&&editor.open&&page==='users'&&pool?.user?.id===owner&&!pool.demo&&isAdmin();
  edit('确认调岗或角色变更',`<div id="accountReview" class="accountRevoke memberTransfer">
    <div class="memberHead"><strong>原账号</strong><button class="simple" type="button" id="memberBack">返回修改</button></div>
    ${memberIdentity(preview,'令牌版本 '+version)}
    <div class="accountNotice"><strong>原账号将永久停用，旧令牌立即失效</strong>
      <p>新账号不会继承原账号的私人模板、任务和草稿。遇到错误时，停用和创建将一起撤销。</p>
    </div>
    <h3>停用影响</h3>
    <div class="accountImpact">${accountImpacts(impact,false)}</div>
    <p>运行中的任务和已下发的运维可继续完成。请先确认交接，避免重复执行。</p>
    <h3>新账号</h3>
    ${memberIdentity(next,'新令牌')}
    <div class="memberPermissions"><strong>${esc(authority)}</strong>
      ${grant('智能体',next.agents.map(id=>names.agent(next.department,id)))}${grant('岗位',next.roles.map(role=>names.position(next.department,role)))}</div>
    <label>输入原账号 ID 确认停用
      <input name="confirmId" required maxlength="64" autocapitalize="none" autocomplete="off" autocorrect="off"
        spellcheck="false" placeholder="${esc(id)}">
    </label>
    <label class="tick"><input type="checkbox" id="memberConfirm" required>已核对交接和新账号的${esc(roles[next.role])}权限</label>
  </div>`,'停用并签发新账号',async data=>{
    if(!live(root)||data.get('confirmId')!==id||!confirmed.checked)throw Error('请核对原账号 ID 和新权限。');
    const ticket=personalTokenTicket();
    root.inert=true;
    try{
      const result=await request(endpoint('users',id,'transfer'),{...next,confirmId:id,version,confirmation});
      if(result?.id!==next.id)throw Error('新账号信息待核对');
      if(live(root))showPersonalToken(next.id,result,ticket,false,id);
    }catch(error){
      if(!live(root))return;
      const uncertain=!error.status||error.status>=500;
      info(uncertain?'转岗结果待核对':'转岗未提交',`<div id="memberConflict">
        <strong>${esc(id)} → ${esc(next.id)}</strong>
        <p role="alert">${uncertain?'未收到确认，不会重复提交。请刷新用户列表并核对审计记录。若新账号已签发但令牌未保存，请在新账号旁选择「换发令牌」。':esc(error.message)}</p>
        <button id="memberReload" type="button">读取最新账号</button></div>`);
      const button=$('#memberReload');
      button.onclick=async()=>{
        if(submitting||!live(button))return;
        button.disabled=true;
        await refresh(false);
        if(!live(button))return;
        button.disabled=false;
        if(!$('#warning').hidden){$('#editError').textContent='暂时无法更新，请检查网络连接。';return;}
        const source=pool.users.find(u=>u.id===id);
        if(!canManageAccount(source)||uncertain){
          editor.close();
          return toast('账号列表已更新，请核对新旧账号与操作日志。');
        }
        userEditor(id,next,true);
      };
    }finally{root.inert=false;}
  });
  const root=$('#accountReview'),input=editForm.elements.confirmId,confirmed=$('#memberConfirm'),save=$('#save');
  $('#memberBack').onclick=()=>{if(!submitting&&live(root))userEditor(id,next,true);};
  save.disabled=true;
  input.oninput=confirmed.onchange=()=>{save.disabled=input.value!==id||!confirmed.checked;};
  root.tabIndex=-1;
  root.focus({preventScroll:true});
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
  const names=memberNames();
  const changeset=(label,group,kind)=>{
    if(!group.roles.length&&!group.agents.length)return '';
    const tags=(ids,name)=>ids.length?`<div><small>${name}</small><span>${esc(ids.join('、'))}</span></div>`:'';
    return `<div class="memberDelta ${kind}"><strong>${label}</strong>
      ${tags(group.agents.map(id=>names.agent(user.department,id)),'智能体')}${tags(group.roles.map(id=>names.position(user.department,id)),'岗位')}</div>`;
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
