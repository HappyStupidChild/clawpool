'use strict';

// One explicit save is one version of a personal manual task. The composer
// holds edits only in memory. Neither the shelf nor a retry can submit a job.
function initializeDrafts(){
  const composer=$('#composer'),shelf=$('#draftShelf'),content=$('#draftContent'),note=$('#draftNote');
  const error=$('#draftError'),back=$('#draftBack'),save=$('#draftSave');
  let saved=null,screen=null,pending=null,baseline='',initial=null;
  const ordinary=()=>composer.open&&pool&&(canOperate()||role()==='employee')&&
    !form.dataset.reusing&&!form.dataset.guided&&!form.dataset.queueDemo;
  const current=t=>t===screen&&shelf.open&&ordinary()&&location.hash===t.hash&&reuseCurrent(t);
  const idPath=id=>'drafts/'+encodeURIComponent(id);
  const online=()=>!document.hidden&&$('#warning').hidden;
  const button=(id,text,style='')=>`<button type="button" id="${id}" class="${style}">${text}</button>`;
  function clear(){
    screen=null;
    content.replaceChildren();
    error.textContent='';
    back.disabled=content.inert=false;
  }
  function suspend(){
    clear();
    shelf.close();
    if(pending&&composer.open)$('#templateStatus').textContent='上次保存待确认，请重新保存或查看草稿。';
  }
  function reset(){
    suspend();
    saved=pending=null;
    baseline='';
    initial=null;
    note.hidden=true;
    note.replaceChildren();
    delete form.dataset.personalDraft;
    form.elements.pin.setCustomValidity('');
    save.textContent='存草稿';
    if(!reuseDraft)$('#composerTitle').textContent='新建任务';
  }
  function show(title,html){
    clear();
    const t=screen={...reuseIdentity(),hash:location.hash,busy:false};
    $('#draftHeading').textContent=title;
    content.innerHTML=html;
    if(!shelf.open)shelf.showModal();
    shelf.scrollTop=0;
    return t;
  }
  function lock(t,busy){
    t.busy=back.disabled=content.inert=busy;
    if(busy)error.textContent='';
  }
  function read(){
    const f=form.elements;
    const data={title:$('#jobTitle').value.trim(),prompt:f.prompt.value,agent:f.agent.value.trim(),
      byRole:f.byRole.value==='role',knowledge:selectedKnowledge()};
    if(role()!=='employee')Object.assign(data,{pin:f.pin.value,tag:f.tag.value.trim(),skill:f.skill.value.trim(),
      desktop:f.desktop.checked,priority:f.priority.valueAsNumber,timeoutSec:f.timeoutSec.valueAsNumber});
    return data;
  }
  function dirty(){
    if(!ordinary())return false;
    if(jobHandoffValue())return true;
    const data=read();
    return !!pending||(saved?baseline!==JSON.stringify(data)||!!saved.missing:
      !!(data.prompt.trim()||data.title||initial!==null&&JSON.stringify(data)!==initial));
  }
  function showError(text){
    $('#formError').textContent=text;
    $('#formError').scrollIntoView({block:'nearest'});
  }
  function sync(){
    const handoff=!!jobHandoffValue();
    save.disabled=handoff;
    if(!saved){
      // A preselected device or library citation belongs to the starting
      // form. Protect changes to routing even before the first instruction.
      initial??=JSON.stringify(read());
      return;
    }
    $('#draftCompare').disabled=!!pending||handoff;
    if(role()!=='employee')syncSavedPin(saved,$('#draftPin'));
    const state=$('#draftState');
    state.textContent=pending?'保存待核对':dirty()?'有未保存的更改':'已保存';
  }
  function mark(data){
    saved={id:data.id,revision:data.revision,missing:data.missing||0,...reuseIdentity(),
      unavailable:data.pinAvailable===false?data.pin:''};
    form.dataset.personalDraft='1';
    form.dataset.requestId=crypto.randomUUID();
    $('#composerTitle').textContent='编辑草稿';
    save.textContent='更新草稿';
    $('#templateStatus').textContent='';
    $('#formError').textContent='';
    note.hidden=false;
    note.innerHTML=`<div class="drHead"><strong>${icon('file')}个人草稿</strong><span id="draftState" role="status"></span></div>
      <div class="drVersion"><p>第 ${saved.revision} 版 · ${esc(date(data.updatedAt))} · 派单成功后移出草稿箱</p>
        ${button('draftCompare','核对版本')}</div>
      <p id="draftPin" class="drWarn" hidden></p>
      ${data.agent&&(!data.targetAllowed&&data.targetAllowed!==undefined||
        role()==='employee'&&!employeeAllowed(data.agent,data.byRole))?
        '<p class="drWarn">原目标授权已变化，请重新选择。</p>':''}
      ${saved.missing?`<label class="tick drWarn"><input type="checkbox" id="draftMissing" required>
        ${saved.missing} 份资料已失效，未带入。我已核对当前选择</label>`:''}`;
    $('#draftCompare').onclick=compare;
    baseline=JSON.stringify(read());
    sync();
  }
  function canSubmit(){
    if(screen?.busy||pending){
      showError('草稿保存尚未确认，请重新点击保存，或从「我的草稿」核对后再派单。');
      return false;
    }
    if(!saved)return true;
    if(!reuseCurrent(saved)){
      showError('请恢复连接并重新核对当前账号和草稿。');return false;
    }
    sync();
    if(form.elements.pin.value===reusePinPlaceholder){form.elements.pin.reportValidity();return false;}
    if(saved.missing&&!$('#draftMissing').checked){$('#draftMissing').reportValidity();return false;}
    return true;
  }
  function attach(job){
    if(saved)job.fromDraft={id:saved.id,revision:saved.revision,missing:saved.missing};
  }
  function validMeta(row){
    return row&&validRef(row.id)&&libCount(row.updatedAt)&&libCount(row.revision)&&row.revision>0&&
      typeof row.title==='string'&&row.title.length<=40&&typeof row.byRole==='boolean'&&
      (row.agent===''||libId(row.agent))&&libCount(row.referenceCount)&&row.referenceCount<=3;
  }
  function validDetail(row,data){
    if(!data||data.id!==row.id||data.revision!==row.revision||data.updatedAt!==row.updatedAt||
       data.title!==row.title||data.agent!==row.agent||data.byRole!==row.byRole||
       !Array.isArray(data.knowledge)||data.knowledge.length+data.missing!==row.referenceCount||
       new Set(data.knowledge.map(r=>r.id)).size!==data.knowledge.length)return false;
    return validComposerDraft(data,true);
  }
  function restore(data){
    const target={agent:data.targetAllowed?data.agent:'',byRole:data.byRole};
    suspend();
    if(!compose('','',target))return false;
    const f=form.elements;
    f.prompt.value=data.prompt;
    $('#jobTitle').value=data.title;
    f.maxAttempts.value='1';
    f.safeToReplay.checked=false;
    if(role()!=='employee'){
      f.byRole.value=data.byRole?'role':'agent';
      f.agent.value=data.agent;
      f.tag.value=data.tag;f.skill.value=data.skill;
      f.desktop.checked=data.desktop;
      f.priority.value=data.priority;f.timeoutSec.value=data.timeoutSec;
      $('#scheduling').open=!!(data.skill||data.desktop||data.priority||data.timeoutSec!==300);
    }
    displayKnowledge('',data.knowledge);
    mark(data);
    if(role()!=='employee'){
      syncSavedPin(saved,$('#draftPin'),data.pin);
      routeSuggestions();
    }
    baseline=JSON.stringify(read());
    availability();
    composer.scrollTop=0;
    $('#draftOpen').focus({preventScroll:true});
    return true;
  }
  // Comparing is read-only. The only possible base for a subsequent save
  // or dispatch is the exact version that the user saw and chose to reopen.
  async function compare(){
    if(!ordinary()||screen?.busy||submitting||pending||!saved)return;
    if(!reuseCurrent(saved))return showError('请恢复连接再核对草稿版本。');
    const source=saved,t=show('核对草稿版本','<p role="status">正在读取已保存版本…</p>');
    const active=()=>current(t)&&saved===source&&!pending;
    function failed(e){
      if(!active())return;
      content.innerHTML='<p>已保留本机编辑。本次核对未写入草稿或派单。</p><div class="drControls">'+
        button('draftKeep','继续编辑')+button('draftRetry','重新核对')+'</div>';
      $('#draftKeep').onclick=suspend;
      $('#draftRetry').onclick=compare;
      failure(t,e?.status===404?{status:404,message:'草稿不存在或已派单，请先核对「我的派单」。'}:e,
        '未能确认同一版本、目标和资料，请重新核对。');
      shelf.scrollTop=0;
    }
    const readLocal=()=>({...read(),title:$('#jobTitle').value,missing:source.missing});
    lock(t,true);
    try{
      const data=await request(idPath(source.id));
      if(!active())return;
      const meta={...data,referenceCount:data?.knowledge?.length+data?.missing};
      if(!validMeta(meta)||data.id!==source.id||data.revision<source.revision||!validDetail(meta,data))throw Error();
      const local=readLocal(),version='第 '+data.revision+' 版';
      const fields=['title','prompt'].filter(k=>local[k]!==data[k]);
      // Compare complete identities and ordered ranges, even when filenames
      // and short reference IDs shown on the phone look identical.
      const changed=['agent','byRole','pin','tag','skill','desktop','priority','timeoutSec','missing'].some(k=>local[k]!==data[k])||
        JSON.stringify(local.knowledge)!==JSON.stringify(data.knowledge.map(libReference));
      function context(d,refs){
        const route=[employeeLabel(d.byRole)+' · '+(d.agent||'待选择')];
        if(role()!=='employee')route.push(d.pin===reusePinPlaceholder?'设备待选择':d.pin||'自动调度',
          '标签 '+(d.tag||'不限'),'技能 '+(d.skill||'不限'),d.desktop?'独占桌面':'共享并发',
          '优先级 '+(d.priority??'未填'),'超时 '+(d.timeoutSec??'未填')+' 秒');
        return '<p>'+esc(route.join(' · '))+'</p><p>引用 '+refs.length+' 份资料'+
          (d.missing?' · 已失效 '+d.missing+' 份':'')+'</p>'+
          refs.map(f=>'<p>'+esc(f.name)+' · '+esc(f.id.slice(0,8))+
            (libHasRange(f)?' · 片段 '+f.start+'–'+f.end:'')+'</p>').join('');
      }
      function optionFor(k,side,label,value){
        return `<div><label><input type="radio" name="dr-${k}" value="${side}">${label}</label>
          <pre tabindex="0">${esc(value||'（空）')}</pre></div>`;
      }
      lock(t,false);
      content.innerHTML=`<div class="drReview"><strong>本机基于第 ${source.revision} 版 · 已保存${version}</strong>
        <p>${fields.length?'请逐项选择要带回的文字。':'标题和指令相同。'}带回表单后仍需手动保存或派单。</p></div>
        ${fields.map(k=>`<fieldset class="drChoice"><legend>${k==='title'?'个人标题':'任务指令'}</legend>
          ${optionFor(k,'local','本机编辑',local[k])}${optionFor(k,'remote','已保存'+version,data[k])}
          </fieldset>`).join('')}
        <section class="drContext">
          ${changed?'<strong>当前表单的设置与资料</strong>'+context(local,knowledgeSession?.chosen()||[]):''}
          <strong>带回${version}的设置与资料</strong>${context(data,data.knowledge)}
          ${data.agent&&!data.targetAllowed||data.pinAvailable===false?'<p class="drWarn">原目标或设备不可用，带回后请重新选择。</p>':''}
          ${role()==='employee'?'':'<p>将关闭自动重试和失联重派。</p>'}
          ${changed?'<label class="tick"><input type="checkbox" id="draftAcceptRoute">已核对差异，采用已保存版本的设置与资料</label>':''}
        </section>
        <div class="drControls">${button('draftKeep','继续本机编辑')}${button('draftApply','带回表单','primary')}</div>`;
      shelf.scrollTop=0;
      const apply=$('#draftApply'),choice=k=>content.querySelector('input[name="dr-'+k+'"]:checked');
      const update=()=>{apply.disabled=fields.some(k=>!choice(k))||changed&&!$('#draftAcceptRoute').checked;};
      content.querySelectorAll('input').forEach(input=>{input.onchange=update;});
      update();
      $('#draftKeep').onclick=suspend;
      apply.onclick=async()=>{
        if(!active()||t.busy||apply.disabled)return;
        lock(t,true);
        try{
          const latest=await request(idPath(source.id));
          if(!active())return;
          if(JSON.stringify(latest)!==JSON.stringify(data)||JSON.stringify(readLocal())!==JSON.stringify(local))throw Error();
          const keep=fields.filter(k=>choice(k).value==='local');
          if(!restore(data))return;
          if(keep.includes('title'))$('#jobTitle').value=local.title;
          if(keep.includes('prompt'))form.elements.prompt.value=local.prompt;
          form.elements.prompt.dispatchEvent(new Event('input',{bubbles:true}));
          $('#templateStatus').textContent='已带回'+version+(dirty()?'，请核对后再保存或派单。':'，请核对派单目标与资料。');
        }catch(e){failed(e);}
      };
    }catch(e){failed(e);}
  }
  function failure(t,e,fallback){
    if(!current(t))return;
    lock(t,false);
    error.textContent=e.status&&e.status<500?e.message:fallback;
    error.scrollIntoView({block:'nearest'});
  }
  async function select(t,row){
    if(dirty()&&!confirm('当前任务有未保存的更改。打开所选草稿会替换当前内容，继续吗？'))return;
    lock(t,true);
    try{
      const data=await request(idPath(row.id));
      if(!current(t))return;
      if(!validDetail(row,data))throw Error();
      restore(data);
    }catch(e){failure(t,e,'草稿内容已改变或读取中断，请刷新列表后再试。');}
  }
  async function remove(t,row){
    const another=saved?.id===row.id||pending?.id===row.id;
    if(another&&(dirty()||saved?.revision!==row.revision)){
      error.textContent='当前表单仍在编辑这份草稿，请先退出编辑再删除。';return;
    }
    const identity=employeeLabel(row.byRole)+' · '+(row.agent||'待选择')+' · 第 '+row.revision+' 版';
    if(!confirm('删除「'+(row.title||'未命名草稿')+'」？\n'+identity+'\n'+date(row.updatedAt)+' · '+row.id+'\n删除后不能恢复。'))return;
    lock(t,true);
    try{
      const result=await request(idPath(row.id)+'/delete',{revision:row.revision});
      if(!current(t))return;
      if(result?.ok!==true)throw Error();
      if(another){suspend();composer.close();toast('已删除当前草稿');return;}
      lock(t,false);
      await open();
    }catch(e){failure(t,e,'删除结果未确认，请刷新列表核对。');}
  }
  function rows(t,items,limit){
    content.innerHTML=`<div class="drHead"><span>当前账号 · ${items.length} / ${limit} 份</span>
        ${button('draftRefresh',icon('refresh')+'刷新','simple')}</div>
      <p>${pool.demo?'演示账号共用，重启后清空。':'仅自己可见。'}点标题继续编辑，确认提交才会派单。</p>
      ${items.length?`<label class="drSearch">${icon('searchIcon')}<input type="search" id="draftQuery" maxlength="64" autocomplete="off" aria-label="搜索草稿" placeholder="搜标题、岗位或智能体"></label>
        <div id="draftRows"></div>`:
        '<div class="drEmpty"><strong>还没有草稿</strong><p>写好部分指令，点「存草稿」。换设备登录同一账号即可继续。</p></div>'}`;
    $('#draftRefresh').onclick=open;
    if(!items.length)return;
    const box=$('#draftRows'),q=$('#draftQuery');
    function draw(){
      const value=q.value.trim().toLowerCase();
      const found=items.filter(item=>[item.title,item.agent].some(s=>s.toLowerCase().includes(value)));
      box.innerHTML=found.map(item=>{
        const title=item.title||'未命名草稿';
        const target=employeeLabel(item.byRole)+' · '+(item.agent||'待选择');
        return `<article class="drRow">
          <button type="button" data-continue="${item.id}">
            <strong>${esc(title)} ${icon('next')}</strong><span>${esc(target)} · ${item.referenceCount} 份资料</span>
            <small>${esc(date(item.updatedAt))} · 第 ${item.revision} 版</small>
          </button>
          <button type="button" class="simple" data-drop="${item.id}" aria-label="删除草稿 ${esc(title)}">删除</button>
        </article>`;
      }).join('')||'<p class="drEmpty">没有匹配的草稿</p>';
    }
    q.oninput=draw;
    box.onclick=event=>{
      const b=event.target.closest('button');
      if(!b||t.busy||!current(t))return;
      const row=items.find(i=>i.id===(b.dataset.continue||b.dataset.drop));
      if(row)void (b.dataset.continue?select:remove)(t,row);
    };
    draw();
  }
  async function open(resumeId){
    if(!ordinary()||submitting||screen?.busy)return;
    if(!online())return showError('连接中断，恢复后再读取草稿。');
    const t=show('我的草稿','<p role="status">正在读取草稿…</p>');
    try{
      const data=await request('drafts');
      if(!current(t))return;
      if(!data||data.limit!==20||!Array.isArray(data.items)||data.items.length>data.limit||
         !data.items.every(validMeta)||new Set(data.items.map(i=>i.id)).size!==data.items.length)throw Error();
      rows(t,data.items,data.limit);
      if(typeof resumeId==='string'){
        const row=data.items.find(item=>item.id===resumeId);
        if(row)await select(t,row);
        else failure(t,new Error(),'这份草稿已变化，请重新选择。');
      }
    }catch(e){
      if(!current(t))return;
      content.innerHTML=button('draftRetry','重新读取');
      $('#draftRetry').onclick=open;
      failure(t,e,'暂时无法读取草稿，请重试。');
    }
  }
  function finish(destination){
    suspend();
    composer.close();
    if(destination!==undefined)location.hash=destination;
  }
  async function commit(t,leaving){
    if(!current(t)||t.busy)return;
    if(!pending&&saved?.missing&&!$('#draftMissing')?.checked)return;
    const op=pending||{id:saved?.id||crypto.randomUUID(),
      body:{...read(),revision:saved?.revision||0,missing:saved?.missing||0}};
    pending=op;
    $('#templateStatus').textContent='';
    sync();
    lock(t,true);
    try{
      const row=await request(idPath(op.id)+'/save',op.body);
      if(!current(t)||pending!==op)return;
      const b=op.body;
      if(!validMeta(row)||row.id!==op.id||row.revision!==b.revision+1||row.title!==b.title||
        row.byRole!==b.byRole||row.agent!==b.agent||row.referenceCount!==b.knowledge.length)throw Error();
      pending=null;
      suspend();
      mark(row);
      const {revision,missing,...values}=b;
      baseline=JSON.stringify(values);
      sync();
      if(leaving&&!dirty()){finish(t.destination);toast('草稿已保存');}
      else{
        note.scrollIntoView({block:'nearest'});
        toast(dirty()?'已找回原保存记录，后续更改仍需保存':'已保存到我的草稿');
      }
    }catch(e){
      if(!current(t)||pending!==op)return;
      if(e.status&&e.status<500)pending=null;
      sync();
      failure(t,e,'保存结果未确认。可用原内容重试，或到「我的草稿」核对。');
      if(pending)$('#draftCommit').textContent='用原内容重试';
      else if(saved&&e.status===409){
        $('#draftCommit').textContent='核对版本';
        $('#draftCommit').onclick=compare;
      }
    }
  }
  function review(leaving=false,destination){
    if(!ordinary()||screen?.busy||submitting)return;
    const handoff=!!jobHandoffValue();
    if(handoff&&!leaving)return showError('草稿不保存交接说明、前序结果和交接资料，请移除后再保存。');
    if(!leaving&&!pending&&!canSubmit())return;
    const data=pending?.body||read();
    if(!leaving&&!data.prompt.trim()){
      showError('请先填写要保存的任务指令。');form.elements.prompt.focus();return;
    }
    const ready=!handoff&&online()&&data.prompt.trim()&&(pending||(!saved?.missing||$('#draftMissing')?.checked)&&
      data.pin!==reusePinPlaceholder);
    const title=pending?'核对上次保存':leaving?'更改尚未保存':saved?'更新个人草稿':'保存个人草稿';
    const t=show(title,`<div class="drReview">
      <strong>${esc(data.title||'未命名草稿')}</strong>
      <p>${esc(employeeLabel(data.byRole)+' · '+(data.agent||'待选择'))} · ${data.knowledge.length} 份资料</p></div>
      <p>${pending?'将使用上次保存的原内容和版本重试，之后的改动需要再保存一次。':
        pool.demo?'演示账号共用，重启后清空。请只填写模拟数据。':
        '指令、标题、目标与资料引用保存在调度器，换设备登录同一账号即可继续。请勿保存凭据或隐私信息。'}</p>
      ${role()==='employee'?'':`<p class="drScope">${esc([data.pin===reusePinPlaceholder?'原设备不可用':data.pin?'固定设备 '+data.pin:'自动调度',
        data.tag&&'标签 '+data.tag,data.skill&&'技能 '+data.skill,data.desktop&&'独占桌面'].filter(Boolean).join(' · '))}</p>
        <p>草稿保留调度设置，重新打开时关闭自动重试和失联重派。</p>`}
      ${handoff?'<p class="drWarn">交接说明、历史结果和交接资料无法存入草稿。放弃更改会清除本次交接。</p>':
        !data.prompt.trim()?'<p class="drWarn">填写指令后才能保存草稿。可点「继续编辑」保留已选资料。</p>':
        !ready?'<p class="drWarn">请先确认网络、指令、失效资料和执行节点，再保存草稿。</p>':''}
      <div class="drControls">
        ${button('draftKeep','继续编辑')}
        ${leaving?button('draftDiscard','放弃更改','simple'):''}
        ${ready?button('draftCommit',pending?'用原内容重试':leaving?'保存并退出':saved?'确认更新':'确认保存','primary'):''}
      </div>`);
    t.destination=destination;
    $('#draftKeep').onclick=suspend;
    if(leaving)$('#draftDiscard').onclick=()=>finish(t.destination);
    if(ready)$('#draftCommit').onclick=()=>commit(t,leaving);
    $('#draftKeep').focus({preventScroll:true});
  }
  function preventLoss(){
    if(!ordinary())return false;
    if(submitting||shelf.open)return true;
    if(!dirty())return false;
    review(true);
    return true;
  }
  // Same-document Back never raises beforeunload. Keep the original route
  // until the user explicitly leaves or confirms saving this form.
  function navigating(event){
    if(!ordinary())return false;
    if(!dirty()&&!screen?.busy){suspend();return false;}
    const destination=location.hash;
    history.replaceState(history.state,'',event.oldURL);
    if(!screen?.busy&&!submitting)review(true,destination);
    return true;
  }
  window.addEventListener('storage',event=>{
    if(pool&&(event.key===tokenKey||event.key===null)&&activeToken!==sessionStorage.getItem(tokenKey))
      signOut('登录身份已变化，请重新登录。');
  });
  back.onclick=suspend;
  shelf.addEventListener('cancel',event=>{if(screen?.busy)event.preventDefault();});
  shelf.addEventListener('close',()=>{if(!shelf.open)clear();});
  composer.addEventListener('cancel',event=>{if(preventLoss())event.preventDefault();});
  document.addEventListener('visibilitychange',()=>{if(document.hidden)suspend();});
  window.addEventListener('pagehide',suspend);
  window.addEventListener('beforeunload',event=>{
    if(!submitting&&dirty()){event.preventDefault();event.returnValue=true;}
  });
  $('#draftOpen').onclick=open;
  save.onclick=()=>review();
  return {reset,suspend,sync,open,canSubmit,attach,preventLoss,navigating};
}
