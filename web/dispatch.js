'use strict';

// Templates contain instruction text only. Personal drafts use their own explicit save path.
function initializeTemplates(){
  const dialog=$('#templates'), panel=$('#templateFields'), error=$('#templateError');
  const apply=$('#templateApply'), status=$('#templateStatus'), back=$('#templateBack');
  let screen=null;
  function open(title,html,label,handler,previous){
    const ticket=screen={handler};
    $('#templatesTitle').textContent=title;
    error.textContent='';
    panel.innerHTML=html;
    apply.hidden=!label;
    apply.disabled=false;
    apply.textContent=label||'';
    back.onclick=previous||(()=>dialog.close());
    back.textContent=previous?'返回列表':'返回任务';
    if(!dialog.open)dialog.showModal();
    dialog.scrollTop=0;
    panel.querySelector('input')?.focus();
    return ticket;
  }
  function current(ticket){return screen===ticket && dialog.open && $('#composer').open && pool;}
  function fail(ticket,err){
    if(current(ticket))error.textContent=err.status?err.message:'连接中断，请重新打开模板列表核对。';
  }
  async function preview(id,button){
    const start=screen;
    button.disabled=true;
    try{
      const item=await request('templates/'+encodeURIComponent(id));
      if(!current(start))return;
      open('使用模板','<strong>'+esc(item.name)+'</strong><pre>'+esc(item.prompt)+'</pre>'+
        (role()==='employee'?'<p>填入后会替换当前指令并保留已选资料。请重新选择授权的派单目标。</p>':
          '<p>填入后会替换当前指令，保留本次选择的设备和资料，关闭自动重试。请重新选择智能体或角色并核对后提交。</p>'),
        '填入指令',()=>{
          const f=form.elements;
          f.prompt.value=item.prompt;
          f.maxAttempts.value='1';
          f.safeToReplay.checked=false;
          f.agent.value='';
          f.prompt.dispatchEvent(new Event('input',{bubbles:true}));
          $('#formError').textContent='';
          status.textContent='已填入，请选择'+(f.byRole.value==='role'?(role()==='employee'?'岗位':'角色'):'智能体');
          dialog.close();
          f.agent.focus();
        },listAll);
    }catch(err){fail(start,err);}
    finally{button.disabled=false;}
  }
  function rows(items){
    panel.querySelector('.templateItems').innerHTML=items.map(t=>
      '<div><button type="button" data-pick="'+esc(t.id)+'"><strong>'+esc(t.name)+'</strong><small>'+esc(date(t.createdAt))+
      '</small></button><button type="button" data-forget="'+esc(t.id)+'" aria-label="删除模板 '+esc(t.name)+'">删除</button></div>'
    ).join('')||'<p class="noTemplates">没有匹配的模板</p>';
  }
  async function listAll(){
    const ticket=open('我的模板','<p role="status">正在加载…</p>');
    try{
      const items=await request('templates');
      if(!current(ticket))return;
      if(!items.length){
        panel.innerHTML='<div class="noTemplates"><strong>还没有模板</strong><p>在新建任务里填写常用指令，选择「存为模板」，下次就能直接套用。</p></div>';
        return;
      }
      panel.innerHTML='<label>按名称查找<input type="search" maxlength="40" placeholder="搜索 '+items.length+' 个个人模板"></label><div class="templateItems"></div>';
      const search=panel.querySelector('input');
      search.oninput=()=>rows(items.filter(t=>t.name.toLowerCase().includes(search.value.trim().toLowerCase())));
      rows(items);
    }catch(err){
      if(current(ticket))panel.replaceChildren();
      fail(ticket,err);
    }
  }
  panel.addEventListener('click',async event=>{
    const button=event.target.closest('button');
    if(!button)return;
    const {pick,forget}=button.dataset;
    if(pick)return preview(pick,button);
    if(!forget||!confirm('删除「'+button.previousElementSibling.querySelector('strong').textContent+'」？已提交的任务不受影响。'))return;
    const ticket=screen;
    button.disabled=true;
    try{
      await request('templates/'+encodeURIComponent(forget)+'/delete',{});
      if(current(ticket))await listAll();
    }catch(err){fail(ticket,err);}
    finally{button.disabled=false;}
  });
  $('#pickTemplate').onclick=listAll;
  $('#newTemplate').onclick=()=>{
    const prompt=form.elements.prompt.value.trim();
    if(!prompt){
      status.textContent='请先填写指令';
      form.elements.prompt.focus();
      return;
    }
    open('存为个人模板','<label>模板名称<input name="name" required maxlength="40" placeholder="例如 每周销售简报"></label>'+
      '<pre>'+esc(prompt)+'</pre><p>仅保存名称与指令到控制端，当前账号可见。每人最多 50 个。请勿填写账号、密码、客户隐私或其他敏感信息。</p>',
      '保存模板',async ticket=>{
        const name=panel.querySelector('input').value.trim();
        await request('templates',{name,prompt});
        if(current(ticket)){
          dialog.close();
          status.textContent='模板已保存';
        }
      });
  };
  $('#templateForm').onsubmit=async event=>{
    event.preventDefault();
    const ticket=screen;
    if(!ticket?.handler||apply.disabled)return;
    apply.disabled=true;
    error.textContent='';
    try{await ticket.handler(ticket);}
    catch(err){fail(ticket,err);}
    finally{if(current(ticket))apply.disabled=false;}
  };
  dialog.addEventListener('close',()=>{
    if(dialog.open)return;
    screen=back.onclick=null;
    panel.replaceChildren();
    error.textContent='';
  });
  form.addEventListener('input',()=>{status.textContent='';});
  form.addEventListener('reset',()=>{status.textContent='';});
}


// The only persistent recovery data is a per-tab, per-account request ID. Never store
// instructions or attachments in browser storage. A receipt check cannot create work.
function initializeReceipts(){
  const bar=$('#receiptBar'), lookup=$('#checkReceipt'), repeat=$('#repeatRequest');
  const inspect=$('#inspectReceipt'), clear=$('#clearReceipt'), restore=$('#restoreDraft');
  const refused=err=>[400,403,404,409,413,415,422,429].includes(err.status);
  const number=$('#receiptNumber'),label=$('#receiptId'),copy=$('#copyReceipt'),sent=$('#receiptSent');
  const valid=receipt=>typeof receipt?.id==='string'&&/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(receipt.id);
  const current=id=>!!pending?.receipt&&pending.receipt.id===id&&pending.owner===pool?.user?.id;
  const storageKey=()=> 'clawpoolPending.'+pool.user.id;
  let pending=null;
  function reset(){
    pending=null;
    bar.hidden=true;
    bar.classList.remove('confirmed');
    number.hidden=sent.hidden=inspect.hidden=true;
    receiptFollowButton('');
    label.textContent='';
    $('#receiptState').textContent=$('#receiptHint').textContent='';
  }
  function sync(){
    if(!pending?.receipt)return;
    const {id}=pending.receipt;
    if(!current(id))return reset();
    const offline=!$('#warning').hidden;
    receiptFollowButton(id);
    inspect.disabled=offline;
    const recent=pool.jobs.find(j=>j.id===id);
    const status=recent&&Object.hasOwn(states,recent.status)?states[recent.status]:'';
    const message=offline?'已收到回执，恢复连接后再核对执行状态。':
      status?'最近同步状态 · '+status:'控制端已受理。点「查看本次任务」核对最新状态。';
    if($('#receiptHint').textContent!==message)$('#receiptHint').textContent=message;
  }
  function draw(item,note){
    if(pending!==item)return;
    const confirmed=!!item.receipt;
    bar.hidden=false;
    bar.classList.toggle('confirmed',confirmed);
    number.hidden=sent.hidden=!confirmed;
    label.textContent=confirmed?item.receipt.id:'';
    $('#receiptState').textContent=confirmed?(item.recovered?'已找回任务':'任务已提交'):
      item.busy?'正在核对上次提交':'上次提交尚未确认';
    if(confirmed)sync();
    else {
      receiptFollowButton('');
      $('#receiptHint').textContent=note || '连接中断，请先查询回执，避免重复派单。';
    }
    inspect.hidden=!confirmed;
    lookup.hidden=confirmed;
    repeat.hidden=confirmed||!item.job||!!item.refusal;
    restore.hidden=confirmed||!item.job||!item.missing||!!item.job.fromDraft;
    restore.disabled=repeat.disabled=lookup.disabled=clear.disabled=!!item.busy;
  }
  function resolved(item,receipt,recovered=true){
    if(pending!==item)return;
    sessionStorage.removeItem(storageKey());
    // A confirmed request must no longer retain the instruction, title or attachments.
    pending={receipt:{id:receipt.id},owner:item.owner,recovered};
    draw(pending);
    if(!document.hidden)bar.scrollIntoView({block:'nearest'});
  }
  async function checkReceipt(resend=false,recover=false){
    const item=pending;
    if(!item || item.receipt || item.busy || !pool || ((resend||recover)&&!item.job))return;
    if(item.owner!==pool.user.id || activeToken!==sessionStorage.getItem(tokenKey)){
      signOut('登录状态已改变，请重新登录。');
      return;
    }
    item.busy=true;
    draw(item);
    try{
      let receipt;
      try{receipt=await request('jobs/receipt',undefined,item.key);}
      catch(err){
        // Only an explicit 404 and a user decision allow resending, and only with
        // the very same request ID and body, even if the first POST is still in flight.
        if(err.status!==404||pending!==item)throw err;
        item.missing=true;
        if(recover && !item.job?.fromDraft && !submitting){
          const prompt=item.job.prompt;
          // A missing receipt does not make a copied job an ordinary draft.
          // Recheck the original and its references before releasing the key.
          if(item.job.copyOf){
            const draft=await readReuse(item.job.copyOf);
            if(pending!==item)return;
            if(!draft||submitting||document.hidden||!$('#warning').hidden){
              item.busy=false;
              return draw(item,'未能核对原任务，请先检查连接和任务状态。原请求号仍保留。');
            }
            sessionStorage.removeItem(storageKey());
            reset();
            if(composeReuse({...draft,prompt},item.job.handoff)){
              $('#jobTitle').value=item.job.title||'';
              $('#templateStatus').textContent='已取回编辑的指令，派单设置和资料已按原任务重新核对。';
              form.elements.prompt.focus();
            }
            return;
          }
          sessionStorage.removeItem(storageKey());
          reset();
          if(!compose('','',undefined,undefined,item.job.handoff))return;
          displayKnowledge();
          form.elements.pin.value='';
          form.elements.agent.value='';
          form.elements.prompt.value=prompt;
          $('#jobTitle').value=item.job.title||'';
          if(role()!=='employee')routeSuggestions();
          availability();
          $('#templateStatus').textContent='已取回指令，请重新核对派单设置和资料';
          form.elements.prompt.focus();
          return;
        }
        if(!resend||item.refusal)throw err;
        try{receipt=await request('jobs',item.job,item.key);}
        catch(rejection){
          if(refused(rejection))item.refusal=rejection.message;
          throw rejection;
        }
      }
      if(pending!==item || !valid(receipt))throw Error('未收到有效回执');
      resolved(item,receipt);
      await refresh();
    }catch(err){
      item.busy=false;
      const note=item.refusal?'重发未通过。'+item.refusal+'。可取回指令重新编辑。':err.status===404&&!resend?
        '暂时未查到回执。'+(item.job?'请稍后再查，或用原请求号重发同一任务。':'页面已重新加载，未保留指令。请核对任务队列后再决定是否新建。'):
        err.status?'尚未确认，请核对队列。'+err.message:'网络连接中断。请在恢复连接后查询回执。';
      draw(item,item.job?.fromDraft&&item.missing?
        '尚未确认草稿派单。请核对原请求和我的派单。确认未受理后，可关闭提醒并重新打开原草稿。':note);
    }
  }
  lookup.onclick=()=>checkReceipt();
  repeat.onclick=()=>{
    if(confirm('将先查回执，仅在查不到时用原请求号和原内容重发。确定继续吗？'))checkReceipt(true);
  };
  restore.onclick=()=>{
    if(submitting)return toast('正在同步，请稍后再试');
    if(pending?.job?.fromDraft)return;
    const note=(pending?.job?.copyOf?'取回指令，按原任务重新核对资料和派单设置':'取回指令')+
      (pending?.job?.handoff?'并带回本次交接选项，请重新核对资料和目标':'');
    if(confirm('请先核对原任务没有生效。将再次查询回执，若仍查不到，'+note+'并清除本地提醒。下次提交会使用新请求号，可能重复执行。继续吗？'))checkReceipt(false,true);
  };
  clear.onclick=()=>{
    if(!pending || pending.busy)return;
    if(!pending.receipt && !confirm('请先核对队列。关闭提醒会丢弃这份待确认请求的记录，无法撤销已经收到的任务。仍要关闭吗？'))return;
    sessionStorage.removeItem(storageKey());
    reset();
  };
  inspect.onclick=()=>{
    if(!pending?.receipt)return;
    const id=pending.receipt.id;
    if(!current(id)||!$('#warning').hidden||document.hidden)return;
    void openScopedDetail(id,{fromSent:true});
  };
  copy.onclick=()=>{
    const id=pending?.receipt?.id;
    if(id&&current(id))void copySentId(label,id,()=>current(id)&&!bar.hidden);
  };
  function resume(){
    reset();
    if(role()==='viewer')return;
    const key=sessionStorage.getItem(storageKey());
    if(key && /^[0-9a-f-]{36}$/i.test(key)){
      pending={key,owner:pool.user.id};
      void checkReceipt();
    }
  }
  window.addEventListener('online',()=>checkReceipt());
  function mayCompose(){
    if(!pending)return true;
    if(pending.receipt)return true;
    if(!pending.sending){
      bar.scrollIntoView({block:'center'});
      bar.focus({preventScroll:true});
    }
    toast('请先核对上一次提交的回执');
    return false;
  }
  $('#composer').addEventListener('cancel',event=>{if(pending?.sending)event.preventDefault();});
  async function send(job){
    if(!mayCompose())return;
    const item={job,key:form.dataset.requestId,owner:pool.user.id,sending:true,busy:true};
    sessionStorage.setItem(storageKey(),item.key);
    reset();
    pending=item;
    try{
      const receipt=await request('jobs',job,item.key);
      if(item!==pending)return;
      if(!valid(receipt))throw Error('未收到有效回执');
      resolved(item,receipt,false);
      return receipt;
    }catch(err){
      if(item!==pending)return;
      if(refused(err)){
        sessionStorage.removeItem(storageKey());
        reset();
        throw err;
      }
      item.sending=item.busy=false;
      $('#composer').close();
      void checkReceipt();
      bar.scrollIntoView({block:'center'});
      bar.focus({preventScroll:true});
    }
  }
  return {send,mayCompose,resume,reset,sync,current};
}
