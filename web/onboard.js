'use strict';
let onboardSession;
function resetOnboarding(){
  const active=onboardSession;
  onboardSession=null;
  active?.release();
  const dialog=$('#enroll');
  if(dialog.open)dialog.close();
  $('#enrollForm').reset();
  $('#obNames').replaceChildren();
  $('#obNaming').hidden=true;
  $('#obPresetFields').hidden=true;
  $('#obSample').textContent='';
  $('#obCount').textContent='';
  $('#obSuggestion').hidden=true;
  $('#obSuggestion').textContent='';
  $('#obSource').hidden=true;
  $('#obSource').textContent='';
  $('#networkHelp').textContent='';
  for(const d of dialog.querySelectorAll('details[open]'))d.open=false;
  $('#obReview').replaceChildren();
  $('#invitations').replaceChildren();
  $('#enrollError').textContent='';
}

// A suggestion from the visible snapshot, never a reservation. Preview still
// checks retired IDs, hardware bindings and other changes on the controller.
function suggestNodeNumber(state){
  const occupied=new Set();
  let highest=0;
  const remember=id=>{
    const match=/^mini-(\d{1,6})$/i.exec(id);
    if(!match)return;
    const number=Number(match[1]);
    occupied.add(number);
    highest=Math.max(highest,number);
  };
  for(const id of state.registeredNodes||[])remember(id);
  for(const node of state.nodes)remember(node.id);
  for(const item of state.enrollments)if(item.claimed||item.expiresAt>state.now)remember(item.id);
  if(highest<999999)return highest+1;
  for(let n=1;n<=999999;n++)if(!occupied.has(n))return n;
  return null;
}
function syncTickets(){
  onboardSession?.sync();
}
function initializeOnboarding(){
  const dialog=$('#enroll');
  $('#addDevice').onclick=()=>{
    if(!pool||!isAdmin()||dialog.open)return;
    resetOnboarding();
    startOnboarding(dialog);
  };
  dialog.addEventListener('close',()=>{if(!dialog.open)resetOnboarding();});
  document.addEventListener('visibilitychange',()=>{
    if(!onboardSession)return;
    if(document.hidden)onboardSession.mask();
    else syncTickets();
  });
}

function startOnboarding(dialog,prepared=[]){
  const form=$('#enrollForm'), f=form.elements, review=$('#obReview'), results=$('#invitations');
  const demo=pool.demo,owner=pool.user?.id,events=new AbortController();
  const on=(el,name,fn)=>el.addEventListener(name,fn,{signal:events.signal});
  const session=onboardSession={sync(){},mask(){},release(){
    events.abort();
    $('#obKnownAgents')?.remove();
    clearError();
    form.inert=false;
    $('#previewInvitations').disabled=false;
    session.stop?.();
  }};
  const active=()=>session===onboardSession && dialog.open && pool && pool.user?.id===owner && isAdmin();
  const title=$('#enrollTitle'),err=$('#enrollError');
  const pages=[form,review,results];
  let busy=false,invalid=null,issuing=0;
  // Intercept only deliberate exits from this dialog. Programmatic cleanup
  // on logout, loss of access or a route change must never wait for consent.
  function leave(event,action){
    if(demo||!active())return;
    const destination=action==='setup'?'离开并勾选接单设置':action==='firstJob'?'离开并准备测试任务':action==='node'?'离开并检查设备':'关闭接入窗口';
    session.mask();
    session.sync();
    const remaining=session.remaining?.()||0;
    if(!issuing&&!remaining)return;
    const warning=issuing?
      '正在签发 '+issuing+' 个接入码。离开后，即使签发成功也无法查看这些码。':
      '本批还有 '+remaining+' 个接入码尚未确认兑换。离开后无法再次查看，已签发的码不会自动撤销。';
    if(!confirm(warning+'\n确定'+destination+'吗？')){
      event.preventDefault();
      event.stopPropagation();
    }
  }
  on(dialog,'cancel',event=>leave(event,'close'));
  on(dialog,'click',event=>{
    const setup=event.target.closest('.obSelectSetup');
    if(setup){
      leave(event,'setup');
      if(event.defaultPrevented||!active()||!setup.isConnected)return;
      const id=setup.closest('[data-ticket]').dataset.ticket;
      const n=findNode(id);
      if(!n?.setupPending||!showEnrollment()||setup.dataset.generation!==pool.enrollmentRefs?.[id])return;
      // Open only this ticket after the remaining-code warning was accepted.
      history.pushState(null,'','#nodes/'+encodeURIComponent(id)+'/enrollment');
      route();
      if(!setupIssue(n))commissionEditor(n);
      return;
    }
    const action=event.target.closest('button[data-action]')?.dataset.action;
    if(['close','node','firstJob'].includes(action))leave(event,action);
  });
  function clearError(){
    err.textContent='';
    if(!invalid)return;
    invalid.removeAttribute('aria-invalid');
    invalid.removeAttribute('aria-errormessage');
    invalid=null;
    form.before(err);
  }
  on(form,'input',event=>{
    if(!invalid||event.target===invalid||event.target===f.network&&invalid===f.endpoint)clearError();
  });
  function step(index){
    clearError();
    for(const [i,part] of pages.entries()){
      part.hidden=i!==index;
      const li=$('.obSteps').children[i];
      li.classList.toggle('done',i<index);
      if(i===index)li.setAttribute('aria-current','step');
      else li.removeAttribute('aria-current');
    }
    if(index===0)review.replaceChildren();
    dialog.scrollTop=0;
    title.focus({preventScroll:true});
  }
  function fail(message,field){
    clearError();
    if(field){
      // Keep the error next to its field, outside labels and two-column grids.
      invalid=field;
      (field.closest('.obAgents,.obNetwork')||field.closest('label')||field).after(err);
      field.setAttribute('aria-invalid','true');
      field.setAttribute('aria-errormessage',err.id);
    }
    err.textContent=message;
    (field||err).focus({preventScroll:true});
    if(field)field.scrollIntoView({block:'center'});
    else dialog.scrollTop=0;
  }
  function lock(value){
    busy=value;
    form.inert=value;
    $('#previewInvitations').disabled=value;
    review.inert=value;
    dialog.setAttribute('aria-busy',String(value));
  }
  const enabled=['new','expired','active'];
  const names={new:'新节点',expired:'旧码已过期',active:'已有有效码',registered:'已登记',bound:'原设备占用',static:'静态配置',retired:'已退役'};
  const validId=v=>/^[A-Za-z0-9][a-zA-Z0-9_-]{0,63}$/.test(v);
  const split=v=>v.trim().split(/[，,\s]+/).filter(Boolean);
  const inRange=(field,min,max)=>/^\d+$/.test(field.value)&&Number(field.value)>=min&&Number(field.value)<=max;
  // Labels belong to exact IDs, never to row positions. Conflict removal,
  // reordering and editing a generated sequence must not rename another Mac.
  const drafts=new Map(),fields=new Map(),namesBox=$('#obNames');
  function renderNames(ids){
    if(invalid&&namesBox.contains(invalid))clearError();
    for(const [id,input] of fields){
      if(input.value)drafts.set(id,input.value);
      else drafts.delete(id);
    }
    fields.clear();
    namesBox.replaceChildren();
    if(!demo&&ids.length<=100)for(const id of ids){
      if(!validId(id)||fields.has(id)||activeToken&&id.includes(activeToken))continue;
      const label=document.createElement('label'),key=document.createElement('span'),input=document.createElement('input');
      key.textContent=id;
      input.dataset.node=id;
      input.maxLength=64;
      input.value=drafts.get(id)||'';
      input.placeholder='留空使用节点 ID';
      input.setAttribute('aria-label',id+' 的设备名称');
      label.append(key,input);
      namesBox.append(label);
      fields.set(id,input);
    }
    $('#obNaming').hidden=!fields.size;
  }
  const count=()=>{
    const ids=split(f.ids.value),n=ids.length;
    renderNames(ids);
    f.ids.rows=n>1||f.ids.value.length>28?2:1;
    $('#obCount').textContent=n+' / 100';
    $('#obFill').textContent=n?'替换列表':'填入列表';
    $('#obSuggestion').hidden=!suggestion||f.ids.value!==suggestion;
  };
  function sequence(){
    if(!inRange(f.start,0,999999)||!inRange(f.count,1,100)||!inRange(f.padding,1,6))return [];
    const prefix=f.prefix.value.trim();
    const list=Array.from({length:Number(f.count.value)},(_,i)=>prefix+String(Number(f.start.value)+i).padStart(Number(f.padding.value),'0'));
    return list.every(validId)?list:[];
  }
  function sample(){
    const list=sequence();
    $('#obSample').textContent=list.length>1?list[0]+' 至 '+list.at(-1):
      list[0]||'请核对前缀、起始值（0–999999）、数量（1–100）和位数（1–6）。';
    $('#obFill').disabled=!list.length;
  }
  function generator(show){
    $('#obGenerate').setAttribute('aria-expanded',String(show));
    $('#obGenerate').textContent=show?'收起编号':'批量编号';
    $('#obSequence').hidden=!show;
    if(show)sample();
  }
  on(f.ids,'input',count);
  on($('#obGenerate'),'click',()=>generator($('#obSequence').hidden));
  on($('#obSequence'),'input',sample);
  on($('#obFill'),'click',()=>{
    if(!sequence().length)return;
    f.ids.value=sequence().join(', ');
    count();
    generator(false);
    clearError();
    f.ids.focus();
  });
  const addressHelp={
    lan:'填写运行调度器的那台电脑的内网地址。请勿填写待接入 Mac 的 IP。设备需能通过内网或 VPN 访问此入口。',
    wan:'填写已配置的 Worker 专用 HTTPS 域名。跨网也可走企业 VPN。不要公开管理端口或 OpenClaw 网关。',
    local:'仅当 Worker 和调度器位于同一台 Mac 时使用。其他 Mac 的 127.0.0.1 指向它自己。'
  };
  const localHost=u=>['127.0.0.1','localhost','[::1]'].includes(u.hostname);
  const privateHost=v=>/^https:\/\/(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(v);
  let mode;
  const addresses=new Map();
  function describeNetwork(){
    const matched=!demo&&pool.workerUrl&&f.endpoint.value.trim()===new URL(pool.workerUrl).origin;
    const source=$('#obSource');
    source.hidden=!matched;
    source.textContent=matched?'已识别调度端设置 · '+(mode==='local'?'同机测试':
      f.internal.checked?'使用内部 CA，请核对证书':'使用系统信任证书'):'';
  }
  function setNetwork(){
    if(mode)addresses.set(mode,{value:f.endpoint.value,ca:f.internal.checked});
    mode=f.network.value;
    const local=mode==='local',lan=mode==='lan';
    const preset={local:'http://127.0.0.1:4310',lan:'https://192.168.1.50:9443',wan:'https://workers.example.com'}[mode];
    const configured=pool.workerUrl && new URL(pool.workerUrl);
    const suitable=configured && localHost(configured)===local && (mode!=='wan'||!privateHost(configured.origin));
    const value=suitable?configured.origin:demo||local?preset:'';
    f.endpoint.placeholder=lan&&!demo?'https://调度端内网IP:9443':preset;
    f.endpoint.value=addresses.get(mode)?.value??value;
    f.internal.checked=addresses.get(mode)?.ca??(lan&&(demo||privateHost(value)));
    f.internal.closest('label').hidden=local;
    $('#networkHelp').textContent=addressHelp[mode];
    describeNetwork();
  }
  on(f.network,'change',setNetwork);
  on(f.endpoint,'input',describeNetwork);
  on(f.internal,'change',describeNetwork);

  // Suggestions are drawn from the visible fleet only. Never import
  // another device's permissions or change this form without user input.
  const choices=!demo&&agentChoices(pool.nodes,'仅填入接入配置，不会自动授权。名称来自已有设备，请以目标 Mac 实际安装和允许使用的智能体 ID 为准。');
  if(choices){
    const details=document.createElement('details');
    details.id='obKnownAgents';
    details.innerHTML='<summary>从已有设备选择智能体 ID</summary>'+choices;
    form.querySelector('.obAgents').parentElement.append(details);
    bindAgentChoices(f.agents,details,events.signal);
  }

  const discovering=()=>!demo&&$('#obDiscover').checked;
  function setSetup(){
    const discover=discovering(),preset=$('#obPresetFields');
    if(invalid&&preset.contains(invalid))clearError();
    preset.hidden=discover;
    for(const input of preset.querySelectorAll('input'))input.disabled=discover;
    $('#obModeHint').textContent=discover?
      '使用 RC63 或更新的 Worker。首次连接只上报设备和 OpenClaw 清单，勾选接单设置前不会派单。':
      '本批设备共用预设配置。不同配置请分批接入。';
    $('#obPreparation').textContent=discover?
      '无需提前整理智能体 ID。接入后请根据各机实际发现的清单，逐台核对接单范围。':
      '可执行 openclaw agents list 核对允许接单的智能体 ID。';
  }
  $('#obMode').hidden=demo;
  $('#obPreset').checked=demo;
  $('#obDiscover').checked=!demo;
  on($('#obMode'),'change',setSetup);
  setSetup();
  function config(){
    const discover=discovering();
    const inputs=[f.ids,f.endpoint,...fields.values(),...(discover?[]:[f.agents,f.tags])];
    if(activeToken && inputs.some(el=>el.value.includes(activeToken)))
      return fail('请移除接入配置中的登录凭据。');
    const ids=split(f.ids.value);
    if(!ids.length||ids.length>100||!ids.every(validId))
      return fail('填写 1 至 100 个 ID。每个限 64 位，以英文字母或数字开头，可含下划线或短横线。',f.ids);
    const unique=new Set();
    for(const id of ids){
      const key=id.toLowerCase();
      if(unique.has(key)||['constructor','server','prototype'].includes(key))return fail(id+' 重复或属于保留名，节点 ID 不区分大小写。',f.ids);
      unique.add(key);
    }
    const labels=[];
    for(const id of ids){
      const input=fields.get(id),name=input?.value.trim()||'';
      if(!demo&&!input)return fail('节点 ID 已变化，请重新核对节点和设备名称。',f.ids);
      if(name.length>64||/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name))
        return fail('设备名称最多 64 字，请移除控制字符和换行。',input);
      labels.push(name);
    }
    const address=f.endpoint.value.trim();
    let u;
    try{u=new URL(address);}catch{return fail('请填写完整的调度器 Worker 入口，包含协议、主机和端口。',f.endpoint);}
    const local=mode==='local',internal=!local&&f.internal.checked;
    if(local!==localHost(u))return fail('回环地址仅适合同机测试。请按设备位置核对接入方式。',f.endpoint);
    if((demo&&u.port==='4311')||(!demo&&/(^|\.)example\.com\.?$/.test(u.hostname)))
      return fail('演示端口和示例域名不可用于接入。请核对调度器 Worker 入口。',f.endpoint);
    const host=/^(?:\[[a-f0-9:.]+\]|[a-z0-9][a-z0-9._-]*)$/i;
    if(!host.test(u.hostname)||u.origin.length>2048 || !/^https?:\/\/[^/?#\s@'\\]+\/?$/i.test(address) || u.port==='0' || (!local&&u.protocol!=='https:'))
      return fail('请填写站点根地址，不含账号、路径和查询参数。跨设备接入必须使用 HTTPS。',f.endpoint);
    // Compare configured origins, never reserve port numbers. Different
    // networks may publish a Worker on any authorized HTTPS port.
    if(!local){
      const hint=pool.workerUrl?'请使用 Worker 入口 '+pool.workerUrl+'。':'请核对 Worker 的 HTTPS 入口。';
      if(u.origin===pool.mobileUrl||u.origin===location.origin&&u.origin!==pool.workerUrl)
        return fail('这是管理控制台地址。'+hint,f.endpoint);
      if(u.origin===pool.appUrl&&u.origin!==pool.workerUrl)
        return fail('这是外部应用地址。'+hint,f.endpoint);
    }
    const base={ids,url:u.origin,internal};
    if(discover||labels.some(Boolean))base.setup={discover,names:labels};
    if(discover)return base;
    const agents=splitIds(f.agents.value),tags=splitIds(f.tags.value);
    const reserved=v=>['constructor','prototype'].includes(v.toLowerCase());
    if(agents.some(reserved))return fail('智能体不能使用保留名称 constructor 或 prototype。',f.agents);
    if(tags.some(reserved))return fail('标签不能使用保留名称 constructor 或 prototype。',f.tags);
    if(!agents.length||!agents.every(validId)||agents.length>256)
      return fail('请填写 1 至 256 个有效智能体 ID，格式与节点 ID 相同。',f.agents);
    if(!tags.every(validId)||tags.length>256)return fail('最多可填 256 个标签，格式与节点 ID 相同。',f.tags);
    if(!inRange(f.slots,1,64))return fail('整机并发上限应为 1 至 64 的整数。',f.slots);
    const expected={agents,tags,slots:Number(f.slots.value)};
    return {...base,expected,...expected};
  }
  const payload=({ids,setup,expected})=>({ids,...(setup?{setup}:{}),...(expected?{expected}:{})});
  function settings(c){
    const pair=(label,value)=>`<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`;
    return `<dl class="obSettings">
      ${pair('Worker 入口',c.url)}
      ${pair('证书',c.internal?'内部 CA':c.url.startsWith('http:')?'本机 HTTP':'系统信任')}
      ${c.setup?.discover?pair('接单设置','连接后逐台勾选'):pair('智能体',c.agents.join('、'))+pair('单机并发',c.slots)}
      ${c.tags?.length?pair('能力标签',c.tags.join('、')):''}
    </dl>
      ${localHost(new URL(c.url))?'<p class="obNotice" id="obLocal">同机测试只适用于调度器所在的 Mac。其他 Mac 请返回修改，选择「局域网或 VPN」或「跨网 HTTPS」，填写可访问的 Worker 入口。</p>':''}`;
  }
  function showReview(c,preview){
    const {items,revision}=preview;
    const blocked=items.filter(x=>!enabled.includes(x.state));
    const existing=items.filter(x=>x.state==='active');
    const safe=items.filter(x=>enabled.includes(x.state));
    const rows=[...blocked,...existing,...items.filter(x=>['new','expired'].includes(x.state))];
    review.innerHTML=`
      <div class="obLine"><h3>核对 ${items.length} 台 Mac</h3><button class="simple" type="button" id="obEdit">返回修改</button></div>
      ${settings(c)}
      <p>${demo?'演示预览，不签发真实接入码。':'实际接单范围以设备授权和心跳为准。'}</p>
      <div class="obLine obHeading"><strong>节点检查</strong><span>${safe.length} 台可签发${blocked.length?' · '+blocked.length+' 台冲突':''}</span></div>
      <ul class="obChecks" tabindex="0" aria-label="节点检查结果">${rows.map(({id,state,expiresAt})=>
        `<li data-check-id="${esc(id)}"><strong>${esc(namedNode(c,id))}</strong>
          <div>${expiresAt?`<small>${esc(date(expiresAt))} 到期</small>`:''}
          <span class="obBadge ${enabled.includes(state)?state:'conflict'}">${names[state]}</span></div>
        </li>`).join('')}</ul>
      ${blocked.length?`<p class="obNotice">已登记、已有绑定、退役或静态配置的节点不能签发。请返回修改${safe.length?'，或从本批列表移除冲突项':''}。现有设备不受影响。</p>
        ${safe.length?`<button type="button" id="obRemove">移除 ${blocked.length} 个冲突项并重新预览</button>`:''}`:
      `${existing.length?`<label class="tick obNotice"><input type="checkbox" id="obReplace">同意替换 ${existing.length} 个有效接入码，原码立即失效。</label>`:''}
        ${demo?'':`<p>每台一码，30 分钟有效。关窗后无法再次查看。</p>`}
        <button type="button" class="primary" id="issue" ${existing.length?'disabled':''}>${demo?'预览接入步骤':'确认签发 '+items.length+' 个接入码'}</button>`}
      <p role="status" id="obStatus"></p>`;
    step(1);
    $('#obEdit').onclick=()=>step(0);
    if($('#obRemove'))$('#obRemove').onclick=()=>{
      f.ids.value=safe.map(x=>x.id).join(', ');
      count();
      read(config(),true);
    };
    const issue=$('#issue'),replace=$('#obReplace');
    if(replace)replace.onchange=()=>{issue.disabled=!replace.checked;};
    if(issue)issue.onclick=async()=>{
      if(!active()||busy||blocked.length||replace&&!replace.checked)return;
      if(demo)return issued(c,items);
      lock(true);
      issuing=c.ids.length;
      $('#obStatus').textContent='正在签发。请保持窗口打开，以便查看接入码。';
      try{
        const {invitations}=await request('invitations',{...payload(c),revision,replace:!!existing.length,confirm:true});
        if(!active())return;
        lock(false);
        issued(c,invitations);
      }catch(e){
        if(!active())return;
        lock(false);
        reconcile(c,e);
      }finally{issuing=0;}
    };
  }
  function reconcile(c,e){
    const uncertain=!e.status||e.status>=500;
    review.innerHTML=`<h3>${uncertain?'签发结果待核实':'本批未签发'}</h3>
      <p class="obNotice">${uncertain?'连接中断，接入码可能已生成。请核对最新状态，已签发的码无法找回。如果仍需接入，重新预览并在确认后替换旧码。':esc(e.message)}</p>
      <p id="obReconcile" role="status">正在读取调度器的登记状态…</p>
      <div class="obActions"><button id="obEdit">返回修改</button><button id="obRetry" class="primary">重新预览</button></div>`;
    step(1);
    $('#obEdit').onclick=()=>step(0);
    $('#obRetry').onclick=()=>read(c,true);
    const message=$('#obReconcile'),snapshot=pool;
    refresh(false).then(()=>{
      if(!active()||!message.isConnected)return;
      if(snapshot===pool||!$('#warning').hidden){message.textContent='暂时无法核对。请在网络恢复后重新预览，系统不会自动补发。';return;}
      const selected=new Set(c.ids.map(id=>id.toLowerCase()));
      const matched=pool.enrollments.filter(d=>selected.has(d.id.toLowerCase())&&!d.claimed&&d.expiresAt>pool.now);
      message.textContent='当前本批有 '+matched.length+' 个有效接入码。重新预览只检查状态，不会签发。';
    });
  }
  async function read(c,again=false){
    if(!c||!active()||busy)return;
    lock(true);
    clearError();
    try{
      const preview=demo?{items:c.ids.map(id=>({id,state:findNode(id)?'registered':'new'}))}:
        await request('invitations/preview',payload(c));
      if(!active())return;
      lock(false);
      showReview(c,preview);
    }catch(e){
      if(!active())return;
      lock(false);
      if(again)step(0);
      fail(e.status?e.message:'未能读取节点状态，请检查连接后重新预览。');
    }
  }
  on(form,'submit',e=>{e.preventDefault();if(!busy&&!form.hidden)read(config());});
  function issued(c,tickets){
    review.replaceChildren();
    step(2);
    trackOnboarding(session,c,tickets,results,active,settings(c));
  }
  $('#enrollHint').textContent=demo?'演示环境仅预览操作，不会签发接入码。':'用逗号或换行分隔，签发前可逐台核对。';
  if(!demo&&prepared.length)$('#enrollHint').textContent='已带入节点 ID。请重新核对设备名称、入口、证书和接单方式，再预览签发。';
  const next=demo||prepared.length?null:suggestNodeNumber(pool);
  const suggestion=next?'mini-'+String(next).padStart(2,'0'):'';
  if(next)f.start.value=next;
  $('#obSuggestion').textContent=suggestion?'按已登记设备和有效接入码建议，可修改。':'';
  f.ids.value=demo?'mini-04':prepared.join(', ')||suggestion;
  const configured=pool.workerUrl&&new URL(pool.workerUrl);
  f.network.value=configured&&localHost(configured)?'local':configured&&!privateHost(configured.origin)?'wan':'lan';
  $('#obHistory').hidden=demo;
  on($('#obHistory'),'click',()=>{
    if(!active()||demo||busy)return;
    resetOnboarding();
    openEnrollmentHistory();
  });
  generator(false);count();setNetwork();lock(false);
  dialog.showModal();
  step(0);
}

function namedNode(c,id){
  const name=c.setup?.names[c.ids.indexOf(id)];
  return name?name+'（'+id+'）':id;
}

function trackOnboarding(session,c,tickets,results,active,settings){
  // A ticket is usable only once a fresh /state confirms its generation.
  // Neither the invitation code nor the device credential belongs in the setup JSON.
  const demo=pool.demo,initial=pool,rows=[],discover=!!c.setup?.discover;
  const pending='•••• ••••';
  let lastState,clockAt,wallAt,revealing=null;
  results.innerHTML=`<div class="obProgress">
      <div class="obLine"><h3 id="obTotal">${demo?'接入示例':'已签发 '+tickets.length+' 个接入码'}</h3>
        ${demo?'':'<button class="simple" id="obRefresh">'+icon('refresh')+'刷新</button>'}</div>
      <progress max="${tickets.length}" value="0" aria-label="已连接设备数" ${demo?'hidden':''}></progress>
      <p>${demo?'演示环境仅预览。真实设备请在正式控制端接入。':'关闭后可在「接入设备 → 接入批次」复查进度。接入码仅本次可见，请勿分享截图。'}</p>
    </div>
    <ol class="obGuide">
      <li>在目标 Mac 解压 ${discover?'RC63 或更新版本的 ':''}ClawPool-Worker.zip。${c.internal?'核验根证书指纹，将证书放在 ops/root.crt。':''}</li>
      ${discover?`<li>双击「执行机控制台.command」，粘贴或导入该机配置。通过安全渠道单独交付接入码，核对入口后按提示接入并启动 Worker。</li>
        <li>等待首次心跳。设备显示「待勾选」后，点击「勾选接单设置」，从检测结果中选择接单成员和并发。</li>`:
        `<li>双击「接入或启动执行机.command」，在节点 ID 提示处粘贴对应配置，核对目标后输入 yes 开始预检。</li>
        <li>通过安全渠道单独交付本机接入码，按提示输入。启动后保持窗口打开。</li>`}
    </ol>
    <details><summary>核对本批配置</summary>${settings}</details>
    <p role="status" id="obSync"></p>
    <div class="obFilter" ${tickets.length===1?'hidden':''}>
      <input type="search" id="obSearch" aria-label="查找节点" placeholder="节点 ID 或名称" spellcheck="false" autocomplete="off" autocapitalize="none">
      <select id="obFilter" aria-label="按接入状态筛选">
        <option value="">全部状态</option>
        <option value="waiting">待接入</option>
        <option value="claimed">已登记</option>
        ${discover?'<option value="pending">待勾选</option>':''}
        <option value="seen">已接入</option>
        <option value="lost">已失效</option>
      </select>
    </div>
    <p id="obEmpty" hidden>当前没有匹配的设备。</p>`;
  const progress=results.querySelector('progress'),search=$('#obSearch'),filter=$('#obFilter');
  const plainConfig=id=>JSON.stringify(discover?
    {format:'clawpool-worker-v2',id,url:c.url,internal:c.internal}:
    {format:'clawpool-worker-v1',id,url:c.url,agents:c.agents,tags:c.tags,slots:c.slots,internal:c.internal});
  function mask(row){
    if(!row.revealed)return;
    row.revealed=false;
    row.view.textContent=pending;
    row.reveal.textContent='显示接入码';
    row.reveal.setAttribute('aria-expanded','false');
  }
  session.mask=()=>{
    revealing=null;
    rows.forEach(mask);
  };
  // Count the entire batch, including rows hidden by a filter. A temporary
  // loss of connectivity prevents revealing a code but must not discard it.
  session.remaining=()=>rows.filter(row=>row.ticket.code).length;
  function filterRows(){
    let n=0;
    const term=search.value.trim().toLowerCase();
    for(const row of rows){
      row.el.hidden=!row.search.includes(term)||!!filter.value&&filter.value!==row.stage;
      if(row.el.hidden)mask(row);
      else ++n;
    }
    $('#obEmpty').hidden=n>0;
  }
  search.oninput=filter.onchange=()=>{session.mask();filterRows();};
  const refreshBtn=$('#obRefresh');
  if(refreshBtn)refreshBtn.onclick=async()=>{
    refreshBtn.disabled=true;
    await refresh(false);
    if(active())refreshBtn.disabled=false;
  };
  const opts=discover?'':'--agents '+c.agents.join(',')+' --slots '+c.slots+(c.tags.length?' --tags '+c.tags.join(','):'');
  for(const ticket of tickets){
    const {id,expiresAt}=ticket,el=document.createElement('article');
    const name=namedNode(c,id);
    el.dataset.ticket=id;
    el.innerHTML=`<div class="obLine"><h3>${icon('mini')}<span>${esc(name)}</span></h3><span class="obBadge"></span></div>
      <div class="ticketState"></div>
      <div class="obSetup">
        <div class="obActions">
          <button class="obCopy" aria-label="复制 ${esc(id)} 配置">${icon('copy')}复制配置</button>
          ${demo?'':`<button class="obReveal" disabled aria-expanded="false">显示接入码</button>`}
        </div>
        <span class="obCopied" role="status"></span>
        <div class="obSecret" ${demo?'hidden':''}>
          <code class="ticketCode">${pending}</code>
          <small>${expiresAt?'有效至 '+esc(clock(expiresAt)):''}</small>
        </div>
        <details class="obPlain"><summary>查看配置（不含接入码）</summary><pre tabindex="0">${esc(plainConfig(id))}</pre></details>
        <details><summary>改用终端接入</summary>
          <p>新登记默认每小时更新参考地址。macOS 授权后，自动查址将坐标保留三位小数发送给 Apple 地图。仅手动查址请${discover?'在预检时输入 yes-manual':'在登记命令末尾加 --address-hours 0'}。</p>
          ${discover?'<p>双击「接入或启动执行机.command」，按提示粘贴该机的单行配置。完成预检后，单独输入接入码。</p>':
          `<p>在执行机目录逐行执行。按提示单独输入本机接入码。</p>
          <pre>node ops/enroll.mjs --url '${esc(c.url)}' --id ${esc(id)} ${esc(opts)}${c.internal?' --ca ops/root.crt':''}</pre>
          <pre>${c.internal?'NODE_EXTRA_CA_CERTS="$PWD/ops/root.crt" ':''}node --env-file=ops/${esc(id)}.env worker.mjs</pre>`}
        </details>
      </div>`;
    results.append(el);
    const get=s=>el.querySelector(s);
    const row={ticket,el,search:name.toLowerCase(),badge:get('.obBadge'),stage:'waiting',setup:get('.obSetup'),state:get('.ticketState'),
      view:get('.ticketCode'),reveal:get('.obReveal'),revealed:false};
    rows.push(row);
    const notice=get('.obCopied');
    get('.obCopy').onclick=async()=>{
      if(!active())return;
      session.mask();
      try{
        await navigator.clipboard.writeText(plainConfig(id));
        if(active())notice.textContent='已复制 '+id+' 配置，不含接入码。';
      }catch{
        if(!active())return;
        notice.textContent='无法直接使用剪贴板，请手动复制下方整行配置。';
        get('.obPlain').open=true;
        get('.obPlain pre').focus();
      }
    };
    if(row.reveal)row.reveal.onclick=async()=>{
      if(!active()||revealing)return;
      const showing=row.revealed;
      session.mask();
      if(showing)return;
      revealing=row;
      row.reveal.disabled=true;
      const snapshot=pool;
      await refresh(false);
      if(!active()||revealing!==row)return;
      revealing=null;
      session.sync();
      if(!row.available||pool===snapshot||row.el.hidden||document.hidden)return;
      row.revealed=true;
      row.view.textContent=ticket.code;
      row.reveal.textContent='隐藏接入码';
      row.reveal.setAttribute('aria-expanded','true');
    };
  }
  function describe(row,stage,label,state){
    row.stage=stage;
    if(row.badge.className!=='obBadge '+stage)row.badge.className='obBadge '+stage;
    if(row.badge.textContent!==label)row.badge.textContent=label;
    if(state||row.state.hasChildNodes())update(row.state,state);
    row.setup.hidden=stage!=='waiting';
    if(row.reveal)row.reveal.disabled=!row.available||row===revealing;
  }
  session.sync=()=>{
    if(!active())return;
    if(demo){
      for(const row of rows)describe(row,'waiting','演示预览','');
      return;
    }
    if(pool!==lastState){
      lastState=pool;
      clockAt=performance.now();wallAt=Date.now();
    }
    const elapsed=Math.max(performance.now()-clockAt,Date.now()-wallAt);
    const stale=pool===initial||!$('#warning').hidden||elapsed>15000;
    const now=pool.now+elapsed;
    const message=stale?(pool===initial&&$('#warning').hidden?'正在核对接入码…':'同步中断。核对最新状态前已隐藏接入码，请刷新。'):'';
    if($('#obSync').textContent!==message)$('#obSync').textContent=message;
    let connected=0,claimed=0,unconfigured=0;
    const drafts=new Map(pool.enrollments.map(item=>[item.id,item]));
    for(const row of rows){
      const {ticket}=row,{id}=ticket;
      const draft=drafts.get(id),node=!draft&&findNode(id);
      const same=!!ticket.inviteId&&draft&&!draft.claimed&&draft.inviteId===ticket.inviteId&&draft.expiresAt===ticket.expiresAt;
      const expired=now>=ticket.expiresAt;
      row.available=!stale&&same&&!expired&&!!ticket.code;
      if(!row.available)mask(row);
      if(pool===initial){
        // The initial status read can stay offline past the expiry deadline.
        if(expired)ticket.code=null;
        describe(row,expired?'lost':'waiting',expired?'已过期':'核对中','');
      }
      else if(ticket.inviteId&&(node||draft?.claimed)&&pool.enrollmentRefs?.[id]===ticket.inviteId){
        ticket.code=null;
        row.view.textContent='已使用';
        if(node){
          ++connected;
          if(node.setupPending===true){
            ++unconfigured;
            const issue=stale?'等待调度端同步，恢复后再勾选。':setupIssue(node);
            describe(row,'pending',issue?'待核对':'待勾选',issue?
              `<p>${esc(issue)}</p><div class="tools">${action('node',id,'检查设备')}</div>`:
              `<div class="tools"><button type="button" class="primary obSelectSetup" data-generation="${esc(ticket.inviteId)}">勾选接单设置</button></div>`);
          }else describe(row,'seen','已接入',`<div class="tools">${pill(nodeStatus(node))}${action('node',id,'检查设备')}
            ${!stale&&hasAgent(node)?action('firstJob',id,'准备测试任务'):''}</div>`);
        }else{
          ++claimed;
          describe(row,'claimed','已登记','<p>正在等待首次心跳。请检查执行机窗口是否仍在运行。</p>');
        }
      }else if(!same||expired||!ticket.code){
        ticket.code=null;
        const label=!same?'已替换或撤销':'已过期';
        row.view.textContent=label;
        describe(row,'lost',label,'<p>请核对设备登记状态。如需继续接入，请重新预览并签发。</p>');
      }else describe(row,'waiting','待接入','');
    }
    const title='已接入 '+connected+' / '+tickets.length+' 台'+(unconfigured?' · '+unconfigured+' 台待勾选':'')+(claimed?' · '+claimed+' 台待心跳':'');
    if($('#obTotal').textContent!==title)$('#obTotal').textContent=title;
    if(progress.value!==connected)progress.value=connected;
    filterRows();
  };
  const ticker=demo?null:setInterval(()=>session.sync(),1000);
  session.stop=()=>{
    clearInterval(ticker);
    session.mask();
    for(const t of tickets)t.code=null;
  };
  session.sync();
  if(!demo)refresh(false);
}
