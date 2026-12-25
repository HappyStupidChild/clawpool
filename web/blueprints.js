'use strict';

// Previews are explicit snapshots. A background state refresh must never replace
// a user's selection or silently accept a newer target version on their behalf.
let blueprintSession=null;
function resetBlueprints(){
  const dialog=blueprintSession;
  if(!dialog) return;
  blueprintSession=null;
  dialog.close();
  dialog.remove();
}

function openBlueprints({nodes=[],source,planId}={}){
  if(!pool || !canOperate() || !['nodes','overview','users','management'].includes(page) || (source && !isAdmin()) || blueprintSession?.open) return;
  resetBlueprints();
  const admin=isAdmin(), scope=new Set(nodes), owner=pool.user?.id;
  const dialog=document.createElement('dialog');
  dialog.id='blueprintDialog';
  dialog.setAttribute('aria-labelledby','bpTitle');
  dialog.innerHTML=`
    <div class="dialogHead">
      <div class="bpHeading"><span>${icon('people')}</span><div>
        <h2 id="bpTitle" tabindex="-1">岗位方案</h2>
        <p>${admin?'管理员':'运维只读'} · ${pool.demo?'模拟环境':'智能体调度策略'}</p>
      </div></div>
      <button id="bpClose" type="button" class="simple" aria-label="关闭岗位方案">${icon('x')}</button>
    </div>
    <p id="bpStatus" role="status"></p>
    <p id="bpError" role="alert" tabindex="-1"></p>
    <div class="bpBody" role="region" aria-labelledby="bpTitle" tabindex="0"></div>
    <div class="bpFoot"></div>`;
  document.body.append(dialog);
  blueprintSession=dialog;
  const get=s=>dialog.querySelector(s);
  const body=get('.bpBody'),foot=get('.bpFoot'),error=get('#bpError'),status=get('#bpStatus');
  const live=()=>blueprintSession===dialog && dialog.open && pool && pool.user?.id===owner && canOperate() && isAdmin()===admin;
  const btn=(id,label,kind='',disabled=false)=>`<button type="button" id="bp${id}" class="${kind}" ${disabled?'disabled':''}>${label}</button>`;
  const home=()=>btn('Home','方案库');
  const again=()=>btn('Refresh',icon('refresh')+'刷新');
  const path=id=>'blueprints/'+encodeURIComponent(id);
  const catalog=memberNames();
  const departmentName=id=>id?catalog.department(id):'未分组';
  const policy=p=>`角色 ${esc(p.roles.join('、') || '无')} · 并发 ${esc(p.limit ?? '跟随本机')}`;
  const title=t=>`<strong><bdi>${esc(t.node)}</bdi> / <bdi>${esc(agentWithId(t.agentName,t.agent))}</bdi></strong>`;
  const spec=p=>`<div class="bpSpec"><h3><bdi>${esc(p.name)}</bdi>${p.revision?`<small class="bpRev">版本 ${p.revision}</small>`:''}</h3>
    <p>${policy(p)}</p><p>必需技能 ${esc(p.skills.join('、') || '无')}</p></div>`;
  const on=(key,fn)=>{ const el=get('#bp'+key); if(el) el.onclick=fn; };
  let writing=false;
  dialog.oncancel=e=>{if(writing) e.preventDefault();};
  dialog.onclose=()=>{if(blueprintSession===dialog) resetBlueprints();};
  on('Close',()=>{if(!writing) resetBlueprints();});
  dialog.showModal();

  function screen(label,html,actions='',message=''){
    get('#bpTitle').textContent=label;
    status.textContent=message;
    error.textContent='';
    body.innerHTML=html;
    body.scrollTop=0;
    foot.innerHTML=actions;
    on('Home',()=>library());
    get('#bpTitle').focus({preventScroll:true});
  }
  function fail(message){
    error.textContent=message;
    error.focus({preventScroll:true});
  }
  async function read(url,retry,render,message){
    screen('岗位方案','<p class="bpEmpty">正在加载…</p>','',message);
    let data;
    try{ data=await request(url); }
    catch(e){
      if(!live()) return;
      screen('岗位方案','',home()+btn('Retry','重新加载','primary'),message);
      fail(e.message);
      on('Retry',retry);
      return;
    }
    if(live()) render(data);
  }
  // The server may have committed even if the connection dropped. In that case
  // require a new read, never automatically replay the write.
  async function write(url,data,done,recheck){
    if(writing || !admin || !live()) return;
    writing=true;
    error.textContent='';
    status.textContent='正在提交，请稍候…';
    body.inert=foot.inert=get('#bpClose').disabled=true;
    let result,problem;
    try { result=await request(url,data); }
    catch(e){ problem=e; }
    writing=false;
    if(!live()) return;
    body.inert=foot.inert=get('#bpClose').disabled=false;
    status.textContent='';
    if(problem){
      if(problem.status===409 && url.endsWith('/update')){
        // Preserve unsaved input. A conflict must not silently rebase on a
        // newer revision or resubmit another administrator's changes.
        fail(problem.message+'。已保留本次输入，可返回对比页核对最新版本。');
      }else if(!problem.status || problem.status>=500 || (problem.status===409 && url!=='blueprints')){
        screen('重新核对岗位方案','',home()+btn('Check','刷新核对','primary'));
        fail(!problem.status || problem.status>=500 ? '尚未收到明确结果。请先核对最新方案和应用记录，避免重复提交。'
          : problem.message+'。请刷新后重新核对。');
        on('Check',recheck);
      } else fail(problem.message);
      return;
    }
    void refresh(false);
    done(result);
  }

  function library(history=false,message='',requested=1){
    const reload=()=>library(history,'',requested);
    read('blueprints'+(history&&requested>1?'?page='+requested:''),reload,({plans,changes,page,pages,total})=>{
      const list=plans.map((p,i)=>`<article class="bpCard">
        ${spec(p)}
        <div class="bpCounts"><span>已关联 ${p.assigned}</span><span class="${p.drift?'bpWarn':''}">偏差 ${p.drift}</span>
          <span class="${p.unavailable?'bpWarn':''}">不可用 ${p.unavailable}</span></div>
        <div class="bpRow"><p>${p.updatedAt?`更新 · ${esc(p.updatedBy)} · ${esc(date(p.updatedAt))}`:`${esc(p.creator)} · ${esc(date(p.createdAt))}`}</p>
          <button type="button" data-compare="${i}" aria-label="对比 ${esc(p.name)}">对比方案 ${icon('next')}</button></div>
      </article>`).join('');
      const records=changes.map((c,i)=>`<article class="bpChange">
        <div class="bpRow"><div><h3>${esc(c.name)} · ${c.count} 项</h3>
          <p>${esc(c.actor)} · ${esc(date(c.at))}</p></div>
          ${admin && c.canUndo?`<button type="button" data-undo="${i}">核对回退</button>`:''}</div>
        ${c.undoneAt?`<p>${esc(c.undoneBy)} 已于 ${esc(date(c.undoneAt))} 回退</p>`:c.reason?`<p class="bpWarn">${esc(c.reason)}</p>`:''}
        <details><summary>原策略 · 批次 ${esc(c.id)}</summary>${applied(c)}${originals(c)}</details>
      </article>`).join('');
      screen('岗位方案',`
        <div class="bpRow bpBar"><div class="bpModes">
          <button type="button" id="bpPlans" aria-pressed="${!history}">方案库 ${plans.length}</button>
          <button type="button" id="bpHistory" aria-pressed="${history}">应用记录</button>
        </div>${again()}</div>
        ${history ? `<p class="bpIntro">全群共 ${total} 批应用记录。回退前请核对整批目标和原策略。</p>
          ${records || '<p class="bpEmpty">暂无应用记录。</p>'}
          ${pages>1?`<div class="bpPager">${btn('OlderBack','上一页','',page===1)}<span>${page} / ${pages}</span>${btn('Older','下一页','',page===pages)}</div>`:''}` :
        `<p class="bpIntro">在已有智能体之间复用路由角色和并发设置。技能只做核验，暂停状态会保留。
          ${scope.size?`对比时只显示已勾选的 ${scope.size} 台设备。`:''}</p>
          ${list?`<div class="bpGrid">${list}</div>`:`<div class="bpEmpty"><h3>还没有岗位方案</h3>
            <p>${admin?'可以从设备的「智能体与技能」复制现有策略，也可以在这里新建。':'请管理员从已有智能体复制策略或新建方案。'}</p></div>`}`}`,
        !history?`<span>集群共享 · ${plans.length} / 50</span>${admin?btn('New',icon('add')+'新建方案','primary',plans.length>=50):''}`:'',message);
      on('Plans',()=>library());
      on('History',()=>library(true));
      on('OlderBack',()=>library(true,'',page-1));
      on('Older',()=>library(true,'',page+1));
      on('New',()=>create());
      on('Refresh',reload);
      for(const b of body.querySelectorAll('[data-compare]')) b.onclick=()=>preview(plans[b.dataset.compare].id);
      for(const b of body.querySelectorAll('[data-undo]')) b.onclick=()=>undo(changes[b.dataset.undo],page);
    },message);
  }

  function create(from,plan,copy=false){
    const node=findNode(from?.node),agent=machineAgent(node,from?.agent);
    if(from && !agent){
      screen('新建岗位方案','',home());
      fail('未找到来源智能体，请刷新设备信息后重试。');
      return;
    }
    const editing=!!plan&&!copy;
    const defaults=plan||(agent?agentPolicy(agent):{roles:[],limit:null});
    const skills=plan?.skills||(agent?listReadySkills(node,agent.id):[]);
    const positions=(pool.organization?.positions||[]).filter(p=>!p.archived);
    const choices=positions.map(p=>option(p.id,departmentName(p.department)+' · '+agentWithId(p.name,p.id))).join('');
    const knownSkills=new Set();
    for(const n of pool.nodes)for(const a of n.machine?.agents||[])
      for(const s of a.skills||[])if(skillReady(s))knownSkills.add(s.name);
    const options=[...knownSkills].sort((a,b)=>a.localeCompare(b,'zh-CN'));
    const initialName=copy?'':plan?.name||'';
    screen(editing?'编辑岗位方案':copy?'复制岗位方案':'新建岗位方案',`
      ${plan?`<div class="bpSpec"><strong>${copy?'来源':'当前'} · ${esc(plan.name)} · 版本 ${plan.revision}</strong>
        <p>${copy?'仅复制方案设置，请另填名称。新方案不继承设备关联和应用记录。':
          `全群已关联 ${plan.assigned} 个智能体。保存后请核对各部门的偏差，逐批应用。原有调度策略会保留到您确认应用。`}</p></div>`:''}
      ${from?`<div class="bpSpec">来源 ${title(from)}
        ${Array.isArray(agent.skills)?'<p>已填入当前角色、并发策略和上报的可用技能。请只保留岗位必需的技能。</p>':
          '<p class="bpWarn">来源智能体的技能尚未核实。仅填入角色和并发。若需要技能，请先核对清单并手动填写。</p>'}</div>`:''}
      <form id="bpCreate" autocomplete="off">
        <label>方案名称<input name="name" required maxlength="40" value="${esc(initialName)}" placeholder="例如，市场简报"></label>
        <label>单个智能体并发上限<input name="limit" type="number" min="1" max="64" value="${esc(defaults.limit)}" placeholder="1 至 64，留空跟随本机"></label>
        <div class="bpField"><label for="bpRoles">路由角色</label>
          ${choices?`<select id="bpKnownRoles" aria-label="从岗位目录添加角色"><option value="">从岗位目录添加角色</option>${choices}</select>`:''}
          <textarea id="bpRoles" name="roles" rows="2" spellcheck="false" placeholder="例如，research, writer">\n${esc(defaults.roles.join(', '))}</textarea>
          <small>目录只填入岗位 ID，也可手动输入，用逗号或空格分隔。应用时按每台设备所属部门匹配岗位。留空将清除原有角色。</small></div>
        <div class="bpField"><label for="bpSkills">必需技能</label>
          ${options.length?`<select id="bpKnownSkills" aria-label="添加已上报技能"><option value="">添加已上报技能</option>${selectItems(options)}</select>`:''}
          <textarea id="bpSkills" name="skills" rows="3" spellcheck="false" placeholder="例如，news.digest">\n${esc(skills.join(', '))}</textarea>
          <small>也可填写准确的技能名称。留空不检查技能。角色和技能各限 32 个，用逗号或空格分隔。</small></div>
        <p class="bpIntro">方案全群共享。保存不会更改员工授权、设备设置或在途任务。应用时保留暂停状态，技能只核验，不安装或复制脚本。</p>
      </form>`,(plan?btn('Back','返回对比'):home())+'<button type="submit" form="bpCreate" class="primary" id="bpSave">保存并对比</button>');
    if(plan)on('Back',()=>preview(plan.id));
    for(const field of ['Roles','Skills']){
      const pick=get('#bpKnown'+field),input=get('#bp'+field);
      if(pick)pick.onchange=()=>{
        const choice=pick.value;
        pick.value='';
        if(!choice)return;
        const values=new Set(splitIds(input.value));
        values.add(choice);
        if(values.size>32)return fail('角色和必需技能分别最多填写 32 个。');
        input.value=[...values].join(', ');
        error.textContent='';
      };
    }
    const form=get('#bpCreate');
    form.onsubmit=e=>{
      e.preventDefault();
      const data=new FormData(form);
      const name=data.get('name').trim(),roles=splitIds(data.get('roles')),skills=splitIds(data.get('skills'));
      const limit=data.get('limit')?Number(data.get('limit')):null;
      if(!name) return fail('请填写方案名称。');
      if(roles.length>32 || skills.length>32) return fail('角色和必需技能分别最多填写 32 个。');
      if(roles.some(v=>!/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(v) || ['constructor','prototype','__proto__'].includes(v)))
        return fail('角色 ID 不符合要求，请检查格式、保留字和 64 字符上限。');
      if(skills.some(v=>!validSkillName(v)))
        return fail('技能名称限 100 字符，以汉字、英文字母或数字开头，可含下划线、短横线和单个点。');
      if(editing)return write(path(plan.id)+'/update',{name,roles,limit,skills,revision:plan.revision},
        p=>preview(p.id,`版本 ${p.revision} 已保存。尚未改动设备策略，关联中有 ${p.drift} 项偏差。`),()=>preview(plan.id));
      write('blueprints',{name,roles,limit,skills},p=>preview(p.id,'方案已保存。请选择要应用的智能体。'),()=>library());
    };
  }

  function preview(id,message=''){
    const reload=()=>preview(id);
    read(path(id),reload,({plan,targets})=>{
      const entries=targets.filter(t=>!scope.size || scope.has(t.node));
      const selected=new Set();
      let detach=false,offset=0,query='',filter='all',department='';
      const departments=[...new Set(entries.map(t=>t.department||''))].sort((a,b)=>a.localeCompare(b,'zh-CN'));
      const size=20;
      const device=id=>findNode(id)?.name || '';
      const differs=t=>t.assigned && t.differences.length;
      const canApply=t=>!t.blocked.length && (!t.assigned || differs(t));
      const enabled=t=>detach?t.assigned:canApply(t);
      const filters={
        all:['全部智能体',()=>true],ready:['可应用',canApply],assigned:['已关联',t=>t.assigned],
        drift:['关联有偏差',differs],blocked:['不可应用',t=>t.blocked.length]
      };
      const marked=t=>detach?'可解除':t.blocked.length?'不可应用':t.assigned?(differs(t)?'关联有偏差':'已关联'):'可应用';
      const state=t=>detach?'bound':t.blocked.length?'blocked':differs(t)?'drift':t.assigned?'bound':'ready';
      const notice=t=>{
        const delta=t.differences.filter(d=>!t.blocked.includes(d));
        return `${delta.length?`<p>${esc(delta.join(' · '))}</p>`:!t.blocked.length?'<p>与方案一致</p>':''}
          ${t.blocked.length?`<p class="bpWarn">${esc(t.blocked.join(' · '))}</p>`:''}
          ${t.notes.length?`<p class="bpNote">${esc(t.notes.join(' · '))}</p>`:''}`;
      };
      const row=(t,i)=>`<article class="bpTarget" data-node="${esc(t.node)}" data-agent="${esc(t.agent)}">
        <div class="bpIdentity">
          ${admin?`<input type="checkbox" id="bpTarget${i}" aria-label="${esc(t.node+' / '+t.agent)}" data-index="${i}"
            ${selected.has(t)?'checked':''} ${enabled(t)?'':'disabled'}>`:''}
          <div><label ${admin?`for="bpTarget${i}"`:''}>${title(t)}</label>
            <p>${esc([t.missing?'':departmentName(t.department),device(t.node),t.missing?'':`运行 ${t.active} 项`].filter(Boolean).join(' · '))}</p></div>
        </div>
        <div class="bpCurrent"><span class="bpBadge ${state(t)}">${marked(t)}</span>
          ${t.boundName?`<small>关联 · ${esc(t.boundName)}</small>`:''}
          <p>${t.missing?'未上报当前策略':policy(t)}</p></div>
        <div class="bpDelta">${notice(t)}</div>
      </article>`;

      function start(feedback='',scroll=0){
        screen('对比岗位方案',`
          <div class="bpRow bpBar">${home()}<div class="bpGroup">
            ${admin?btn('Edit','编辑方案')+btn('Copy','复制方案'):''}
            ${admin && !plan.assigned?btn('Delete','删除方案','bpDanger'):''}${again()}
          </div></div>
          ${spec(plan)}
          <div class="bpRow bpControls">
            ${admin && plan.assigned ? `<div class="bpModes">
              <button type="button" id="bpApply" aria-pressed="${!detach}">应用方案</button>
              <button type="button" id="bpDetach" aria-pressed="${detach}">解除关联</button></div>`:''}
            <div class="bpSearch"><input type="search" id="bpQuery" aria-label="搜索设备或智能体" placeholder="设备或智能体" maxlength="120">
              ${departments.length>1?`<select id="bpDepartment" aria-label="筛选所属部门"><option value="">全部部门</option>${
                departments.map((d,i)=>option(String(i),departmentName(d))).join('')}</select>`:''}
              ${detach?'':`<select id="bpFilter" aria-label="筛选对比状态">
                ${Object.entries(filters).map(([key,[label]])=>option(key,label)).join('')}</select>`}</div>
          </div>
          <p class="bpIntro">${scope.size?`仅显示节点页勾选的 ${scope.size} 台设备。`:''}
            ${detach?'解除只移除方案关联，保留当前岗位与并发策略。已获授权的员工仍可派单。':
              '保留暂停状态。筛选会保留跨部门勾选，刷新预览会清空勾选。'}</p>
          <div id="bpResults"></div>`,
          `<span role="status" id="bpCount"></span>${admin?`<div class="bpGroup">${btn('Clear','清空','simple')}
            ${btn('Review',detach?'核对解除':'核对应用','primary',true)}</div>`:''}`, feedback);
        on('Refresh',reload);
        on('Edit',()=>create(null,plan));
        on('Copy',()=>create(null,plan,true));
        on('Delete',()=>confirmChange('删除方案',spec(plan)+'<p class="bpWarn">删除后无法恢复此方案。不会撤销已应用的岗位策略或员工授权。</p>',
          '已核对该方案没有关联的智能体','确认删除',()=>start(),
          ()=>write(path(id)+'/delete',{revision:plan.revision},()=>library(false,'方案已删除。'),()=>library())));
        on('Apply',()=>mode(false));
        on('Detach',()=>mode(true));
        on('Clear',()=>{selected.clear();draw();});
        on('Review',()=>review(body.scrollTop));
        get('#bpQuery').value=query;
        get('#bpQuery').oninput=e=>{query=e.target.value; offset=0; draw();};
        if(get('#bpDepartment')){
          get('#bpDepartment').value=department;
          get('#bpDepartment').onchange=e=>{department=e.target.value; offset=0; draw();};
        }
        if(!detach){
          get('#bpFilter').value=filter;
          get('#bpFilter').onchange=e=>{filter=e.target.value; offset=0; draw();};
        }
        draw();
        body.scrollTop=scroll;
      }
      function mode(next){
        if(detach===next) return;
        detach=next;
        offset=0;
        filter='all';
        selected.clear();
        start();
      }
      function draw(){
        const q=query.trim().toLowerCase(),predicate=filters[filter][1];
        const matches=entries.filter(t=>(detach?t.assigned:predicate(t)) &&
          (department===''||departments[Number(department)]===(t.department||''))&&
          (!q || [t.node,t.agent,t.agentName||'',departmentName(t.department),device(t.node)].some(v=>v.toLowerCase().includes(q))));
        const visible=matches.slice(offset,offset+size);
        const available=visible.filter(enabled);
        const pageEnd=offset+visible.length;
        const results=get('#bpResults');
        results.innerHTML=`
          <div class="bpRow bpTally" tabindex="-1">
            <span role="status">${matches.length?`${offset+1}–${pageEnd} / `:''}${matches.length} 个智能体</span>
            ${admin && available.length?btn('All',detach?'勾选本页关联项':'勾选本页可应用项','simple'):''}
          </div>
          ${visible.length ? `<div class="bpTable">
            <div class="bpLabels" aria-hidden="true"><span>设备 / 智能体</span><span>状态与当前策略</span><span>差异与提醒</span></div>
            ${visible.map(row).join('')}</div>`:`<p class="bpEmpty">${entries.length?
              '没有匹配的智能体，请核对设备范围和筛选条件。':'暂无上报的智能体，请检查设备接入和探测结果。'}</p>`}
          ${matches.length>size?`<div class="bpPager">${btn('Prev','上一页','',!offset)}${btn('Next','下一页','',pageEnd>=matches.length)}</div>`:''}`;
        const flip=step=>{
          offset+=step*size;
          draw();
          get('#bpResults').scrollIntoView({block:'start'});
          get('.bpTally').focus({preventScroll:true});
        };
        on('Prev',()=>flip(-1));
        on('Next',()=>flip(1));
        const tally=()=>{
          const hidden=selected.size-visible.filter(t=>selected.has(t)).length;
          get('#bpCount').textContent=admin?`已选 ${selected.size} / 50${hidden?' · 另页或隐藏 '+hidden:''}`:
            `已关联 ${plan.assigned} · 偏差 ${plan.drift} · 不可用 ${plan.unavailable}`;
          if(!admin) return;
          get('#bpReview').disabled=!selected.size;
          get('#bpClear').disabled=!selected.size;
          if(get('#bpAll'))get('#bpAll').disabled=available.every(t=>selected.has(t));
        };
        on('All',()=>{
          if(new Set([...selected,...available]).size>50) return fail('本批最多 50 项，请逐项勾选或先提交当前选择。');
          for(const t of available) selected.add(t);
          draw();
        });
        for(const input of results.querySelectorAll('input[data-index]')){
          input.onchange=()=>{
            const t=visible[input.dataset.index];
            if(input.checked && selected.size>=50){
              input.checked=false;
              return fail('本批最多 50 项。');
            }
            if(input.checked)selected.add(t);
            else selected.delete(t);
            error.textContent='';
            tally();
          };
        }
        error.textContent='';
        tally();
      }
      function review(scroll){
        if(!admin || !selected.size) return;
        const items=[...selected];
        const chosen=items.map(({node,agent,version})=>({node,agent,version}));
        const html=spec(plan)+`<p class="bpIntro">${detach?
          '将解除下列智能体与本方案的关联，保留现有调度策略和员工授权。解除后相关批次无法直接回退。':
          '将覆盖下列智能体的岗位与并发上限。对应部门中原本已获授权的员工可通过这些岗位派单，也会影响排队中的任务。暂停状态不变，技能只核验。任一目标复核失败，整批均不应用。'}</p>`+
          items.map(t=>`<div class="bpOriginal">${title(t)}
            <p>${t.missing?'目标缺失':esc(departmentName(t.department))+' · '+policy(t)}</p>
            ${!detach?`<p>应用后岗位 · ${esc(plan.roles.map(id=>catalog.position(t.department,id)).join('、')||'无')}</p>`:''}
            ${notice(t)}</div>`).join('');
        const label=detach?'解除关联':'应用方案';
        confirmChange('核对'+label,html,`已核对全部 ${items.length} 个智能体`,detach?'确认解除':'确认应用',
          ()=>start('',scroll),()=>write(path(id)+(detach?'/detach':'/apply'),{targets:chosen},r=>preview(id,
            detach?`已解除 ${r.changed} 项关联，当前策略已保留。`:
              `已应用 ${r.changed} 项${r.unchanged?'，跳过 '+r.unchanged+' 项一致策略':''}。可在方案库的应用记录中查看。`),reload));
      }
      start(message);
    },message);
  }

  function confirmChange(label,html,check,actionLabel,back,submit){
    if(!admin) return;
    screen(label,html+`<label class="tick bpConfirm"><input id="bpAgree" type="checkbox">${check}</label>`,
      btn('Back','返回')+btn('Commit',actionLabel,'primary',true));
    on('Back',back);
    get('#bpAgree').onchange=e=>{get('#bpCommit').disabled=!e.target.checked;};
    on('Commit',()=>{if(get('#bpAgree').checked) submit();});
  }
  function originals(c){
    return c.targets.map(t=>`<div class="bpOriginal">${title(t)}
      <p>${policy(t)} · ${t.assigned?'保留关联':'解除关联'}</p></div>`).join('');
  }
  function applied(c){
    return c.applied?`<div class="bpSpec"><h3>应用时 · 版本 ${c.applied.revision}</h3>
      <p>${policy(c.applied)}</p><p>必需技能 ${esc(c.applied.skills.join('、')||'无')}</p></div>`:'';
  }
  function undo(c,page){
    const back=()=>library(true,'',page);
    confirmChange('回退整批策略',`<div class="bpSpec"><h3>${esc(c.name)}</h3>
      <p>${esc(date(c.at))} · ${esc(c.actor)} · 批次 ${esc(c.id)}</p></div>
      ${applied(c)}<p class="bpIntro">将恢复本批全部目标的原角色、并发上限和关联状态。保留暂停状态。方案本身的版本不变。任一目标复核失败，整批均不回退。</p>${originals(c)}`,
      `已核对全部 ${c.count} 项原策略和关联状态`,'确认回退',back,
      ()=>write(path(c.planId)+'/undo',{changeId:c.id},r=>library(true,`已回退 ${r.changed} 项。`,page),back));
  }
  if(source)create(source);
  else if(planId)preview(planId);
  else library();
}
