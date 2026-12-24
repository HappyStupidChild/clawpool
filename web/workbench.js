'use strict';

function renderWorkbench(force=false){
  if(!canOpen('workbench')||page!=='workbench')return;
  if($('#wbHome')?.current?.())return $('#wbHome').tick(force);
  const replacing=!!$('#wbHome');
  const token=activeToken,{id,department,revision}=pool.user;
  const root=$('#content');
  views.delete(root);
  root.innerHTML=`<div id="wbHome">
    <div id="wbAlert" role="status">正在读取个人工作台…</div>
    <div class="wbLayout" hidden>
      <div class="wbCol">
        <section class="wbStart wbCard">
          <div class="wbHead"><h2>开始一项工作</h2><span>${esc(department)} · ${esc(id)}</span></div>
          <div class="wbPair">
            <label>派给谁<select id="wbTarget"></select></label>
            <label>任务内容<select id="wbSource"></select></label>
          </div>
          <div id="wbHint"></div>
          <div class="wbButtons">
            <button id="wbJob" class="primary">${icon('jobs')}填写任务</button>
            <button id="wbSchedule">${icon('clock')}定时派单</button>
            <button id="wbTalk">${icon('people')}发起对话</button>
            <button id="wbStar"></button>
          </div>
        </section>
        <section class="wbCard">
          <div class="wbHead"><h2>常用任务</h2><button id="wbNew">${icon('add')}添加常用</button></div>
          <div id="wbShortcuts"></div>
        </section>
        <section class="wbCard">
          <div class="wbHead"><h2>任务动态</h2><a href="#jobs">全部任务 ${icon('next')}</a></div>
          <div class="wbButtons" id="wbTabs">${Object.entries({active:'进行中',attention:'需关注',done:'已交付'}).map(([k,v])=>`<button data-tab="${k}">${v}</button>`).join('')}</div>
          <div id="wbActivity"></div>
        </section>
      </div>
      <div class="wbCol">
        <section class="wbCard">
          <h2>资料与成果</h2>
          <div class="wbLinks">${[['marketplace','plug','应用市场'],['knowledge','roleIcon','企业知识库'],['drive','file','文件中心'],['following','bell','我的关注'],['results','check','结果中心']].map(([k,i,v])=>`<a href="#${k}">${icon(i)}${v}</a>`).join('')}</div>
        </section>
        <section class="wbCard">
          <div class="wbHead"><h2>我的草稿</h2><button class="simple" id="wbDrafts">全部草稿 ${icon('next')}</button></div>
          <div id="wbDraftList"></div>
        </section>
        <section class="wbCard">
          <div class="wbHead"><h2>继续对话</h2><a href="#chat">对话中心 ${icon('next')}</a></div>
          <div id="wbRooms"></div>
        </section>
        <section class="wbCard">
          <div class="wbHead"><h2>定时计划</h2><button class="simple" id="wbPlans">管理计划 ${icon('next')}</button></div>
          <div id="wbPlanList"></div>
        </section>
      </div>
    </div>
    <dialog id="wbDialog" aria-labelledby="wbHeading"></dialog>
  </div>`;
  const home=$('#wbHome'),dialog=$('#wbDialog'),target=$('#wbTarget'),source=$('#wbSource');
  home.current=()=>home.isConnected&&page==='workbench'&&pool?.user?.id===id&&pool.user.department===department&&
    pool.user.revision===revision&&canOpen(page)&&token===activeToken&&token===sessionStorage.getItem(tokenKey);
  let data,updated=0,loading=false,busy=false,tab='active',serial=0;
  const current=()=>home.current()&&operationOnline();
  const targets=()=>employeeChoices().sort((a,b)=>Number(data.stars.includes(employeeKey(b)))-Number(data.stars.includes(employeeKey(a)))||
    Number(b.status==='ready')-Number(a.status==='ready'));
  const describe=t=>employeeLabel(t.byRole)+' · '+(t.name&&t.name!==t.agent?t.name+' ('+t.agent+')':t.agent);
  const find=key=>targets().find(t=>employeeKey(t)===key);
  const stamp=ms=>new Date(ms).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
  const targetOptions=()=>targets().map(t=>option(employeeKey(t),(data.stars.includes(employeeKey(t))?'★ ':'')+describe(t)+' · '+(employeeStatusNames[t.status]||'状态待更新'))).join('');
  const sources=()=>['starter:','template:'].map((prefix,i)=>{
    const group=data.sources.filter(x=>x.source.startsWith(prefix));
    return group.length?`<optgroup label="${i?'个人模板':'常见场景'}">${group.map(x=>option(x.source,x.name)).join('')}</optgroup>`:'';
  }).join('');
  const empty=text=>`<p class="wbEmpty">${esc(text)}</p>`;
  function put(el,html){
    if(el.wbHTML!==html){el.innerHTML=html;el.wbHTML=html;}
  }
  function message(text){
    const el=dialog.open?$('#wbError'):$('#wbAlert');
    el.textContent=text;
    if(text&&el.id==='wbAlert'){
      const retry=document.createElement('button');
      retry.textContent='刷新';
      retry.onclick=load;
      el.append(retry);
    }
  }
  function choices(){
    const key=target.value,old=source.value;
    const unset=target.selectedIndex<0&&(!!target.wbHTML||replacing),missing=source.selectedIndex<0&&!!source.wbHTML;
    put(target,targetOptions()||option('','尚无授权'));
    if(unset)target.selectedIndex=-1;
    else if(key&&key!==target.value)target.value=key;
    put(source,option('','自由填写')+sources());
    if(missing)source.selectedIndex=-1;
    else if(source.value!==old)source.value=old;
    const t=find(target.value);
    $('#wbHint').textContent=!t?(target.options[0]?.value?'请重新选择目标。':'请联系管理员分配岗位或智能体。'):
      source.selectedIndex<0?'模板已变化，请重新选择任务内容。':
      (t.status==='ready'?'':'当前可能需要排队。')+(t.description||'派单前可编辑内容、添加资料。对话只使用所选目标。');
    for(const name of ['Job','Schedule','Talk','Star','New'])$('#wb'+name).disabled=busy||!t||
      (source.selectedIndex<0&&['Job','Schedule'].includes(name))||(name==='New'&&data.shortcuts.length>=12);
    $('#wbStar').textContent=data.stars.includes(target.value)?'取消收藏':'收藏目标';
  }
  target.onchange=source.onchange=choices;
  function activity(){
    for(const b of $('#wbTabs').children)b.setAttribute('aria-pressed',b.dataset.tab===tab);
    const names={running:'执行中',queued:'排队中',review:'待核查',failed:'失败',succeeded:'已交付'};
    put($('#wbActivity'),data.activity[tab].map(j=>`<button class="wbRow" data-action="job" data-id="${esc(j.id)}">
      <span><strong>${esc(j.title||describe(j))}</strong><small>${esc(j.title?describe(j)+' · ':j.id.slice(0,8)+' · ')}${esc(stamp(j.updatedAt))}</small></span>
      <small class="wbFlag ${tab}">${j.warning?'结果需核对':names[j.status]}</small></button>`).join('')||empty('此分类暂无任务。'));
  }
  $('#wbTabs').onclick=e=>{if(e.target.dataset.tab){tab=e.target.dataset.tab;activity();}};
  function paint(){
    choices();
    activity();
    put($('#wbShortcuts'),data.shortcuts.map(x=>`<div class="wbTile">
      <button data-quick="${esc(x.id)}" ${x.reason?'disabled':''}><strong>${esc(x.name)}</strong><small>${esc(x.reason||describe(find(employeeKey(x))||x))}</small></button>
      <button data-edit="${esc(x.id)}" aria-label="管理 ${esc(x.name)}">${icon('controls')}</button></div>`).join('')||
      empty('将常见场景或个人模板和派单目标配对，下次可直接打开填写。'));
    put($('#wbDraftList'),data.drafts.map(x=>`<button class="wbRow" data-draft="${esc(x.id)}"><span><strong>${esc(x.title||describe(x))}</strong><small>${esc(stamp(x.updatedAt))} · ${x.referenceCount} 份资料</small></span>${icon('next')}</button>`).join('')||empty('填写任务时可以保存草稿。'));
    put($('#wbRooms'),data.rooms.map(x=>`<a class="wbRow" href="#chat/${esc(x.id)}"><span><strong>${x.pinned?'置顶 · ':''}${esc(x.title)}</strong><small>${esc(stamp(x.updated))}</small></span>${icon('next')}</a>`).join('')||empty('选择目标后可以发起对话。'));
    const n=pool.scheduleReviewCount;
    put($('#wbPlanList'),(n?`<button class="wbRow" data-plans>${n} 项计划待核查</button>`:'')+
      (data.plans.map(x=>`<button class="wbRow" data-action="schedule" data-id="${esc(x.id)}"><span><strong>${esc(x.name)}</strong><small>下次执行 · ${esc(stamp(x.nextAt))}</small></span>${icon('clock')}</button>`).join('')||empty('暂无已启用计划。')));
    home.querySelector('.wbLayout').hidden=false;
  }
  async function load(){
    if(!current()||busy||loading||dialog.open)return;
    loading=true;
    const ticket=++serial;
    try{
      const next=await request('workbench/view');
      if(!current()||ticket!==serial||dialog.open)return;
      if(!data&&!next.activity.active.length)tab=next.activity.attention.length?'attention':'done';
      data=next;
      updated=Date.now();
      message('');
      paint();
    }catch(e){
      if(home.current()&&ticket===serial)message(e.status?e.message:'个人工作台暂时无法刷新，请检查连接。');
    }finally{if(ticket===serial)loading=false;}
  }
  home.tick=force=>{
    if(!current()||busy||dialog.open)return;
    if(data)choices();
    if(force||Date.now()-updated>10000)load();
  };
  async function run(fn){
    if(!current())return toast('连接或授权已变化，请刷新后重试');
    if(busy)return;
    serial++;
    loading=false;
    busy=true;
    updated=0;
    choices();
    message('');
    const box=dialog.open?dialog:home.querySelector('.wbLayout');
    box.inert=true;
    try{await fn();}
    catch(e){if(home.current())message(e.status?e.message:'操作未确认，请先刷新核对。');}
    finally{
      busy=false;
      box.inert=false;
      if(home.current())choices();
    }
  }
  function launch(scheduled=false,quick){
    const t=find(target.value),version=data.version;
    if(!quick&&(!t||source.selectedIndex<0))return;
    const draft={agent:t?.agent,byRole:t?.byRole};
    const body=quick?{id:quick,version}:{...draft,source:source.value,version};
    run(async()=>{
      const item=quick||body.source?await request('workbench/prepare',body):draft;
      if(!current())return;
      if(!employeeAllowed(item.agent,item.byRole))return message('授权已变化，请重新选择。');
      if(scheduled){
        if(sessionStorage.getItem(scheduleKey()))toast('请先核对上次创建计划的回执，之后再填写新计划。');
        openSchedules('',item);
      }else if(compose('','',item)&&item.prompt){
        form.elements.prompt.value=item.prompt;
        $('#jobTitle').value=item.name;
        form.elements.prompt.dispatchEvent(new Event('input',{bubbles:true}));
      }
    });
  }
  $('#wbJob').onclick=()=>launch();
  $('#wbSchedule').onclick=()=>launch(true);
  $('#wbPlans').onclick=()=>openSchedules();
  $('#wbDrafts').onclick=()=>{if(compose())personalDrafts.open();};
  $('#wbStar').onclick=async()=>{
    const key=target.value;
    await run(()=>request('chat/star',{target:key,star:!data.stars.includes(key)},crypto.randomUUID()));
    if(home.current()&&!$('#wbAlert').textContent)load();
  };
  $('#wbTalk').onclick=()=>run(async()=>{
    const t=find(target.value);
    if(!t)return;
    const {room}=await request('chat/create',{title:describe(t).slice(0,64).replace(/[\uD800-\uDBFF]$/,''),members:[employeeKey(t)]},crypto.randomUUID());
    if(current())location.hash='chat/'+room;
  });
  dialog.oncancel=e=>{if(busy)e.preventDefault();};
  function edit(x){
    const index=data.shortcuts.indexOf(x),version=data.version;
    dialog.innerHTML=`<form id="wbForm">
      <div class="wbHead"><h2 id="wbHeading">${x?'管理':'添加'}常用任务</h2><button type="button" id="wbClose" aria-label="关闭">${icon('x')}</button></div>
      <label>派单目标<select required name="target">${option('','请选择目标')+targetOptions()}</select></label>
      <label>常见场景或个人模板<select required name="source">${option('','请选择内容')+sources()}</select></label>
      <label>名称<input name="label" required maxlength="40" autocomplete="off" value="${esc(x?.name)}"></label>
      <p>${esc(x?.reason||'仅保存目标和模板引用。打开后需确认派单。')}</p>
      <div id="wbError" role="alert"></div>
      <div class="wbButtons">${x?`<button type="button" data-change="up" ${index?'':'disabled'}>前移</button>
        <button type="button" data-change="down" ${index===data.shortcuts.length-1?'disabled':''}>后移</button>
        <button type="button" data-change="remove">移除</button>`:''}
        <button class="primary" type="submit">保存</button></div></form>`;
    const f=$('#wbForm'),a=f.elements.target,s=f.elements.source,n=f.elements.label;
    a.value=x?employeeKey(x):target.value;
    s.value=x?x.source:source.value;
    const fill=()=>{if(!n.value&&s.value)n.value=s.selectedOptions[0].textContent;};
    s.onchange=fill;
    fill();
    $('#wbClose').onclick=()=>dialog.close();
    async function save(action){
      const body={action,version,...(x?{id:x.id}:{})};
      if(['edit','add'].includes(action)){
        const t=find(a.value);
        if(!t)return message('请重新选择授权目标');
        Object.assign(body,{name:n.value,source:s.value,agent:t.agent,byRole:t.byRole});
      }
      if(action==='remove'&&!confirm('从常用任务中移除？原模板将保留。'))return;
      await run(async()=>{
        await request('workbench/save',body,crypto.randomUUID());
        if(home.current())dialog.close();
      });
      if(home.current()&&!dialog.open)load();
    }
    f.onsubmit=e=>{e.preventDefault();save(x?'edit':'add');};
    for(const b of f.querySelectorAll('[data-change]'))b.onclick=()=>save(b.dataset.change);
    dialog.showModal();
  }
  $('#wbNew').onclick=()=>edit();
  home.addEventListener('click',e=>{
    const b=e.target.closest('button')?.dataset;
    if(!b||!current()||busy)return;
    if(b.edit)edit(data.shortcuts.find(x=>x.id===b.edit));
    if(b.quick)launch(false,b.quick);
    if(b.draft&&compose())personalDrafts.open(b.draft);
    if(b.plans!==undefined)openSchedules();
  });
  load();
}
