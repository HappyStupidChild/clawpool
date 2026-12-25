'use strict';

function jobPolicy(reset=false){
  const type=$('#reliabilityKind'),ref=$('#businessId');
  if(reset){type.value='';ref.value='';$('#jobReliability').open=false;}
  const kind=type.value,write=!!kind&&!['copy','analysis','query'].includes(kind);
  ref.disabled=!kind;
  ref.required=!!write;
  ref.oninvalid=()=>{$('#jobReliability').open=true;};
  if(!kind)ref.value='';
  $('#businessCaption').textContent=write?'业务编号（必填）':'业务编号（可选）';
  $('#jobReliability summary').textContent='任务可靠性 · '+(kind?type.selectedOptions[0].textContent:'普通任务');
  $('#policyTip').textContent=write?'同一业务编号只能派单一次，编号会发给智能体。禁止自动重试。失败或结果不明时由管理员核查。':
    '创建订单、修改文件等外部操作请先选择类型。普通任务无业务编号保护。只读任务可在调度选项中设置重试。';
  for(const e of [form.elements.maxAttempts,form.elements.safeToReplay])e.disabled=!!write;
  if(write){form.elements.maxAttempts.value='1';form.elements.safeToReplay.checked=false;}
  return kind?{kind,businessId:ref.value.trim()}:null;
}

function renderReliability(panel){
  if(panel.refreshReliability)return panel.refreshReliability();
  const token=activeToken,user=pool.user.id,hash=location.hash;
  const current=()=>panel.isConnected&&isAdmin()&&pool.user.id===user&&activeToken===token&&
    sessionStorage.getItem(tokenKey)===token&&location.hash===hash;
  const el=id=>panel.querySelector('#rel'+id);
  const fromHash=location.hash.split('/')[2]||'';
  const focus=/^[a-z0-9_-]{1,64}$/i.test(fromHash)?fromHash:'';
  panel.innerHTML=`<section class="panel dcSection" id="relView">
    <div class="dcLine"><h2>任务核查</h2><button id="relReload">${icon('refresh')} 刷新记录</button></div>
    <p>这里列出派单时已选可靠性类型的任务。外部操作失败或结果不明时先接管，再核对补传、业务流水和执行机记录。</p>
    <form id="relSearch"><label>查看范围<select id="relScope">
      <option value="attention">异常隔离队列</option><option value="running">等待与执行中</option>
      <option value="checkpoints">工作流断点</option><option value="closed">已人工结案</option><option value="all">全部策略任务</option>
    </select></label><label>查找任务<input id="relQuery" maxlength="64" placeholder="业务编号或任务 ID" autocomplete="off"></label>
    <button type="submit">查询</button></form>
    <p id="relDraft" hidden>搜索内容尚未提交，下方仍按已应用的条件显示。</p>
    <p id="relCount" role="status"></p><div id="relItems"></div>
    <div class="dcLine"><div class="dcActions"><button id="relPrev">上一页</button><button id="relNext">下一页</button></div>
      <a href="#jobs/review">全部待核查任务</a><a href="#jobs/failed">全部失败任务</a></div></section>`;
  el('Query').value=focus;
  if(focus)el('Scope').value='all';
  let requestNo=0,rows=[],offset=0,due=0,loading=false,resume=false;
  const applied={view:el('Scope').value,query:focus};
  const canAct=r=>current()&&operationOnline()&&!loading&&rows.includes(r);
  function offline(){
    requestNo++;loading=false;resume=true;
    rows=[];el('Items').replaceChildren();
    el('Prev').disabled=el('Next').disabled=true;
    el('Count').textContent='连接中断，恢复后将重新读取已查询的记录。';
    if(editor.open&&editor.querySelector('[data-rel-dialog]')){
      $('#editError').textContent='连接中断，请在恢复后关闭弹窗，重新核对最新记录。';
      $('#save').disabled=true;
    }
  }
  function draw(){
    update(el('Items'),rows.map(r=>{
      const pending=['review','failed'].includes(r.status),label=r.name||r.businessId||r.job;
      const state=r.phase||(r.status==='cancelled'&&r.decision?r.decision:states[r.status]);
      const action=r.workflow?'断点':r.protected&&pending?(r.owner===user?'处理':r.owner?'转接':'接管'):'记录';
      return `<article class="dcFleetRow" data-job="${esc(r.job)}">
        <div><b>${esc(label)}</b><small>${esc(r.label)} · ${esc(r.agent)} · 尝试 ${r.attempts} 次</small></div>
        <div><span class="dcFlag" data-level="${pending||r.seconds!==null&&r.phase!=='执行中'?'attention':r.status==='succeeded'?'matched':'idle'}">${esc(state)}</span>
          <small>${r.seconds===null?date(r.updatedAt):'剩余 '+Math.max(0,r.seconds)+' 秒'}</small></div>
        <div>${esc(r.workflow?r.reason||'待核查恢复':r.owner?'处理人 · '+r.owner:r.protected?'禁止自动重试':'按调度选项执行')}
          <small>${r.reports?'补传 '+r.reports+' 份 · 成功 '+r.successes+' 份':'暂无迟到补传'}</small></div>
        <div class="dcActions"><button data-rel-open>任务</button><button data-rel-review>${action}</button></div>
      </article>`;
    }).join('')||'<p>暂无符合条件的任务。</p>');
  }
  async function load(at=offset){
    if(!current())return;
    if(!operationOnline())return offline();
    const sequence=++requestNo;
    offset=at;resume=false;loading=true;due=Date.now()+12000;
    el('Count').textContent='正在核对记录…';
    el('Prev').disabled=el('Next').disabled=true;
    try{
      const data=await request('reliability/list',{...applied,offset:at});
      if(!current()||sequence!==requestNo)return;
      if(!operationOnline())return offline();
      if(at&&data.total<=at)return load(Math.max(0,at-40));
      rows=data.items;draw();
      el('Count').textContent='共 '+data.total+' 项 · 第 '+(1+at/40)+' 页 · 更新于 '+date(data.now);
      el('Prev').disabled=!at;el('Next').disabled=at+rows.length>=data.total;
    }catch{
      if(!current()||sequence!==requestNo)return;
      rows=[];el('Items').replaceChildren();el('Count').textContent='无法读取记录，请检查连接和权限后刷新。';
    }finally{if(sequence===requestNo)loading=false;}
  }
  // Re-read, never replay a decision or checkpoint when a reply was lost.
  // The refreshed list no longer contains the old dialog's row object.
  async function submit(op,body){
    try{await request('reliability/'+op,body);}
    catch(e){
      if(e.status===400||e.status===422)throw e;
      await load();
      throw Error(e.status===409?e.message+' 请关闭弹窗重新核对。':
        e.status&&e.status<500&&e.status!==408?e.message:'提交结果不明，请关闭弹窗后核对记录。');
    }
    await load();
  }
  function review(r){
    const record=`<div class="dcDialog" data-rel-dialog><b>${esc(r.label)} · ${esc(r.businessId||r.job)}</b>
      <p>任务 ID · ${esc(r.job)}<br>上次执行设备 · ${esc(r.node||'待分配')} · 尝试 ${r.attempts} 次</p>
      <p>收到迟到补传 ${r.reports} 份，其中成功 ${r.successes} 份。</p>
      ${r.owner?'<p>当前处理人 · '+esc(r.owner)+'</p>':''}
      <h3>最近处理记录</h3>
      ${r.events.map(e=>`<p>${date(e.at)} · ${esc(e.actor)} · ${esc(e.label)}<br>${esc(e.note)}</p>`).join('')||'<p>暂无处理记录</p>'}</div>`;
    if(r.workflow){
      if(r.reason)return info('暂不能恢复',record+'<p class="notice">'+esc(r.reason)+'</p>');
      edit('恢复工作流断点',record+`<div class="dcDialog">
        <b>${esc(r.name)}</b><p class="notice">仅重新排队第 ${r.step} 步，保留此前步骤。请先核实原任务未产生外部结果，不确定时不要重试。</p>
        <label>核查依据<textarea name="note" required minlength="4" maxlength="160" placeholder="核对任务回执和业务结果，不填写凭据"></textarea></label>
        <label class="tick"><input type="checkbox" name="verified" required>已核实该步骤可安全重试</label></div>`,
        '确认恢复',async data=>{
          if(!canAct(r)||!data.has('verified'))throw Error('请关闭弹窗后重新核对断点。');
          if(!confirm('确认重新执行「'+r.name+'」的第 '+r.step+' 步？'))return false;
          if(!canAct(r))throw Error('连接或用户已变化，请刷新。');
          await submit('resume',{job:r.job,workflow:r.workflow,revision:r.revision,note:data.get('note')});
          return '已从第 '+r.step+' 步恢复工作流';
        });
      return;
    }
    if(!r.protected||!['review','failed'].includes(r.status))return info('核查记录',record);
    const owner=r.owner===user;
    const actions=owner?{confirmed:'已核实业务完成',compensated:'已在外部完成补偿',close:'终止处理',
      ...(r.mayRetry?{retry:'已核实原操作未发生，批准重试一次'}:{}),release:'解除接管'}:
      {take:r.owner?'从当前处理人转接':'接管任务'};
    edit('业务结果核查',record+`<div class="dcDialog">
      <p class="notice">结案只关闭调度记录，不计作智能体成功。补偿请在原业务系统先行完成，平台只记录核对结论。</p>
      ${owner&&!r.mayRetry?'<p>财务、收到成功补传或重试受限的任务禁止原地重试。</p>':''}
      <label>操作<select name="decision" required><option value="">请选择</option>
        ${Object.entries(actions).map(([k,v])=>option(k,v)).join('')}</select></label>
      <label>核对依据<textarea name="note" minlength="4" maxlength="160" required placeholder="记录核对来源和结论，请勿填写凭据"></textarea></label>
      ${r.kind==='file'&&owner&&r.mayRetry?'<label>仅文件重试时填写核对过的原版本号<input name="fileVersion" maxlength="64" autocomplete="off" placeholder="如 report-v3"></label>':''}
      <label>重新输入业务编号<input name="businessId" required autocomplete="off" maxlength="64"></label></div>`,
      '确认处理',async data=>{
        const action=data.get('decision');
        if(!canAct(r)||!Object.hasOwn(actions,action))throw Error('连接或状态已变化，请关闭弹窗后重新核对。');
        if(data.get('businessId')!==r.businessId)throw Error('请核对业务编号');
        if(!confirm(actions[action]+' · '+r.businessId+(action==='retry'?'\n这会重新执行任务，请确保外部系统尚未执行。':'')))return false;
        if(!canAct(r))throw Error('连接已变化，请刷新。');
        await submit('decide',{job:r.job,revision:r.revision,businessId:r.businessId,action,note:data.get('note'),
          ...(r.kind==='file'&&action==='retry'?{fileVersion:data.get('fileVersion')}:{} )});
        return '核查记录已更新';
      });
  }
  el('Query').oninput=()=>{el('Draft').hidden=el('Query').value.trim()===applied.query;};
  el('Search').onsubmit=e=>{
    e.preventDefault();
    applied.query=el('Query').value.trim();el('Draft').hidden=true;load(0);
  };
  el('Scope').onchange=()=>{
    applied.view=el('Scope').value;
    el('Query').placeholder=applied.view==='checkpoints'?'流程名、流程或任务 ID':'业务编号或任务 ID';
    load(0);
  };
  el('Reload').onclick=()=>load();
  el('Prev').onclick=()=>load(Math.max(offset-40,0));
  el('Next').onclick=()=>load(offset+40);
  el('Items').onclick=e=>{
    const btn=e.target.closest('button'),r=rows.find(x=>x.job===btn?.closest('article')?.dataset.job);
    if(!btn||!r||!canAct(r))return;
    if(btn.hasAttribute('data-rel-review'))review(r);
    else if(btn.hasAttribute('data-rel-open'))openScopedDetail(r.job,{fromQuick:true});
  };
  panel.refreshReliability=()=>{
    if(!current())return;
    if(!$('#warning').hidden||navigator.onLine===false)return offline();
    if(!document.hidden&&!loading&&(resume||!editor.open&&!$('#detail').open&&Date.now()>=due))load();
  };
  load();
}
