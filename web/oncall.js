'use strict';
function renderOnCall(panel){
  if(panel.refreshDuty)return panel.refreshDuty();
  if(pool.demo||!isAdmin())return;
  const owner=pool.user.id,token=activeToken;
  const current=()=>panel.isConnected&&location.hash==='#management/oncall'&&canOpen('management')&&
    activeToken===token&&sessionStorage.getItem(tokenKey)===token&&owner===pool.user.id;
  const live=()=>current()&&operationOnline();
  const el=id=>panel.querySelector('#duty'+id);
  const when=x=>x?new Date(x).toLocaleString('zh-CN',{hour12:false}):'暂无';
  const label=n=>agentWithId(n.name,n.id);
  const select=(values,chosen)=>values.map(v=>`<option ${v===chosen?'selected':''}>${esc(String(v))}</option>`).join('');
  const check=(name,value,text,on)=>`<label class="dutyBox"><input type="checkbox" name="${name}" value="${esc(value)}" ${on?'checked':''}>${esc(text)}</label>`;
  let data,refreshing=false,acting=false,next=0,generation=0,mode='events';
  const allowed=()=>data.devices.filter(n=>data.policy.scope.some(s=>s.id===n.id&&s.identity===n.identity));
  const deviceList=()=>allowed().map(n=>`<option value="${esc(n.id)}">${esc(label(n))} · ${n.online?'在线':'离线'}</option>`).join('');
  const names={events:'值班事件',goals:'持续跟踪',activity:'活动记录',notes:'个人记忆'};
  panel.innerHTML=`<div id="duty">
    <section class="panel dcSection">
      <div class="dcLine"><h2>值班助手</h2><div class="dcActions">
        <button id="dutyReload">${icon('refresh')}刷新</button>
        <button id="dutySettings" class="primary">${icon('controls')}权限与巡检</button></div></div>
      <div id="dutyStats"></div><div role="status" id="dutyStatus">正在读取值班状态…</div>
    </section>
    <div class="dutyGrid">
      <section class="panel dcSection">
        <div class="dcLine"><h3>值班对话</h3><div class="dcActions"><button id="dutyAction">发起操作</button><button id="dutyClear">清空对话</button></div></div>
        <div id="dutyThread" aria-live="polite"></div>
        <div id="dutyPrompt" class="dcActions"></div>
        <form id="dutyForm"><textarea name="text" rows="3" maxlength="500" required aria-label="发给值班助手" placeholder="描述要跟踪的设备、配置或操作，请勿输入密码或令牌"></textarea>
          <div class="dcLine"><label class="dutyBox"><input type="checkbox" name="model">本次请模型分析</label>
          <button type="submit" class="primary">发送</button></div>
          <small id="dutyPrivacy"></small></form>
      </section>
      <section class="panel dcSection">
        <div id="dutyTabs" class="dcActions"></div>
        <div id="dutyRows"></div>
      </section>
    </div></div>`;
  const form=el('Form');
  const button=(op,id,text)=>`<button data-duty="${op}" data-id="${esc(id)}">${text}</button>`;
  const states={pending:'待审批',queued:'待下发',running:'执行中',cancelled:'已取消',done:'成功',review:'待核查',failed:'失败'};
  const route={approval:'#workflows',backup:'#management/backups',certificate:'#certificates',doctor:'#management/services',
    storage:'#management/storage',queue:'#queue',review:'#management/reliability',operation:'#commands'};
  function rows(){
    const {incidents,goals,notes,activity}=data;
    const count={events:incidents.length,goals:goals.filter(g=>g.state!=='done').length,notes:notes.length};
    update(el('Tabs'),Object.entries(names).map(([k,v])=>`<button data-tab="${k}" aria-pressed="${mode===k}">${v}${count[k]?' '+count[k]:''}</button>`).join(''));
    let body='';
    if(mode==='events')body=incidents.map(r=>`<article>
      <a href="${r.scope?'#nodes/'+esc(r.scope):route[r.kind]||'#management'}">${esc(r.scope||'调度端')} · ${esc(r.label)}</a>
      <small>首次 ${when(r.first)} · 检出 ${r.hits} 次${r.normal?' · 观察恢复中':''}</small>
      <div class="dcLine"><b>${r.owner?esc(r.owner)+' 已接管':'等待处理'}</b>
      ${button('incident',r.id,r.owner?'交回值班':'人工接管')}</div></article>`).join('')||
      '<p>当前没有待接管事件。开启巡检后，达到告警次数时会在控制台提醒。</p>';
    if(mode==='goals')body=button('track','','新建跟踪')+goals.map(g=>`<article>
      <b>${esc(g.node)} · ${({met:'条件已达成',stopped:'人工结束',expired:'到期未确认'})[g.outcome]||({active:'跟踪中',paused:'已暂停',done:'已结束'})[g.state]}</b>
      <small>${esc(g.owner)} · ${g.condition?esc(data.conditions[g.condition]):'每 '+g.interval+' 分钟'} · 截止 ${when(g.untilAt)}</small>
      ${g.condition?'<small>'+esc(g.reason)+(g.state==='active'?' · '+g.hits+'/2':'')+'</small>':''}
      ${g.condition&&g.observed?'<small>最近检查 '+when(g.observed)+'</small>':''}
      ${!g.condition&&g.state==='active'?'<small>下次巡检汇报时间不早于 '+when(g.next)+'</small>':''}
      ${g.state!=='done'?'<div class="dcActions">'+button('goal',g.id,g.state==='active'?'暂停':'恢复')+(g.condition?'':button('interval',g.id,'调整频率'))+button('finish',g.id,'结束')+'</div>':''}</article>`).join('');
    if(mode==='notes')body='<p>输入「记住 优先汇报离线设备」保存个人偏好。仅在请模型分析时用于辅助回答，不能作为授权。</p>'+
      notes.map(r=>`<article>${esc(r.note)}<div class="dcLine"><small>${when(r.at)}</small>${button('forget',r.id,'忘记')}</div></article>`).join('');
    if(mode==='activity')body=activity.map(a=>`<article>
      <small>${when(a.at)} · ${esc(a.actor)}</small>${esc(a.note)}
      ${a.operation?'<small>操作号 '+esc(a.operation)+' · '+(states[a.status]||'请核对历史记录')+'</small>':''}</article>`).join('')||'<p>暂无活动。</p>';
    update(el('Rows'),body);
  }
  function draw(){
    const {policy:s,checked,fault,connected,incidents,goals,messages,devices}=data;
    const count=allowed().length;
    const running=s.enabled&&!fault&&checked&&data.now-checked<s.interval*2500;
    update(el('Stats'),[[!s.enabled?'已暂停':running?'巡检中':checked||fault?'巡检异常':'等待首检','上次巡检 '+when(checked)],
      [count+' 台','纳入值班 · 每 '+s.interval+' 秒'],[incidents.filter(r=>!r.owner).length+' 项','待接管事件'],
      [goals.filter(g=>g.state==='active').length+' 项','持续跟踪']].map(([v,k])=>`<div><b>${v}</b><small>${k}</small></div>`).join(''));
    el('Status').textContent=!live()?'连接中断，数据可能过期':count!==s.scope.length?'设备身份已变化，请重新核对授权范围。':
      !s.enabled?'巡检已暂停。请在「权限与巡检」选择设备和允许的操作。':fault?'上轮巡检异常，请核对调度端。':
      '已选 '+s.grants.length+' 项权限 · 连续 '+s.threshold+' 次异常后提醒 · '+(s.digest?'自动研判已开启':'自动研判已关闭');
    const first=allowed()[0]?.id||devices[0]?.id;
    const prompts=['查看值班情况','查看权限',...(first?[count?'跟踪 '+first+' 每15分钟 持续24小时':'纳入值班 '+first]:[]), '授权助手调整并发'];
    update(el('Prompt'),prompts.map(q=>`<button type="button" data-prompt="${esc(q)}">${esc(q)}</button>`).join(''));
    const thread=el('Thread'),end=thread.scrollHeight-thread.scrollTop-thread.clientHeight<36;
    update(thread,messages.map(m=>`<div class="dutyQ">${esc(m.question)}</div><div class="dutyA">${esc(m.answer)}<small>${when(m.at)}</small></div>`).join('')||
      '<div class="dutyA">可以说「等 mini-01 恢复接单后告诉我」，或直接说「把 mini-01 并发上限调到 3」。操作与授权变更会先显示预览。</div>');
    if(end)thread.scrollTop=thread.scrollHeight;
    form.elements.model.disabled=!connected||!s.share||!s.enabled;
    if(form.elements.model.disabled)form.elements.model.checked=false;
    el('Privacy').textContent=form.elements.model.disabled?'本地指令模式 · '+(!connected?'未配置独立 OpenClaw 值班实例':'模型分析未开启'):
      '勾选后，自由提问会附带设备摘要、最近 4 轮对话和 10 条偏好，发送至独立值班实例。';
    rows();
  }
  async function load(){
    if(!live()||refreshing||acting)return;
    refreshing=true;
    const n=++generation;
    try{
      const v=await request('oncall/view',{});
      if(current()&&n===generation){data=v;draw();}
    }catch(e){if(current())el('Status').textContent=e.message;}
    finally{refreshing=false;next=Date.now()+10000;}
  }
  async function post(verb,body){
    if(!live()||acting)throw Error('请检查连接并等待上一次请求完成');
    generation++;acting=true;
    try{
      const r=await request('oncall/'+verb,body);
      if(!current())throw Error('账号或页面已变化，请核对操作记录');
      return r;
    }finally{acting=false;next=0;}
  }
  async function save(verb,body){
    const r=await post(verb,body);
    await load();
    return r.note||'已更新';
  }
  function review(plan){
    edit(plan.policy?'核对授权与值班设置':'确认操作',`<p>${esc(plan.description)}</p>
      <p>${plan.model?'模型提议，请核对设备和操作。':''}仅本次有效，过期时间 ${when(plan.expires)}。</p>`,
      plan.policy?'确认变更':'确认执行',async()=>save('confirm',{id:plan.id,confirmed:true}));
  }
  function settings(){
    const {devices,policy:s,revision,rights,connected}=data;
    edit('权限与巡检',`<div class="dutyEditor">
      ${check('enabled','1','开启后台值班',s.enabled)}
      <label>巡检间隔（秒）<select name="interval">${select([30,60,120,300],s.interval)}</select></label>
      <label>连续异常几次后告警<input type="number" name="threshold" required min="1" max="10" value="${s.threshold}"></label>
      <h3>设备范围</h3><p>勾选项共用下方权限。换机或转部门后需重新勾选。暂停值班或移出范围会暂停相关跟踪。</p>
      <div class="dutyChoices">${devices.map(n=>check('scope',n.id,label(n),s.scope.some(r=>r.identity===n.identity))).join('')||'暂无已上报身份的正式设备'}</div>
      <h3>允许的操作</h3><p>自动核验需同时勾选核验设备。同一事件最多一次，其他操作逐次确认。执行机原有授权继续生效。</p>
      <div class="dutyChoices">${Object.entries(rights).map(([k,v])=>check('grants',k,v,s.grants.includes(k))).join('')}</div>
      <h3>独立 OpenClaw 值班实例</h3>
      ${connected?check('share','1','允许管理员按次选择模型分析',s.share)+
        check('digest','1','异常时自动发送摘要研判（最多每小时一次）',s.digest):'<p>未配置，当前仅本地处理。</p>'}
      <p>自动研判会发送设备 ID、异常和队列统计。分析建议不会自动执行。暂停值班不会停止已下发的操作或独立的设备自愈策略。</p>
      </div>`,'保存值班策略',async f=>{
        const policy={enabled:f.has('enabled'),threshold:+f.get('threshold'),interval:+f.get('interval'),
          grants:f.getAll('grants'),scope:devices.filter(n=>f.getAll('scope').includes(n.id)).map(({id,identity})=>({id,identity})),
          share:f.has('share'),digest:f.has('digest')};
        return save('settings',{policy,revision});
      });
  }
  function operation(){
    const options=data.policy.grants.filter(k=>k!=='auto.probe');
    if(!data.policy.enabled||!allowed().length||!options.length)return settings();
    const devices=allowed();
    edit('发起设备操作',`<label>设备<select name="node">${deviceList()}</select></label>
      <label>操作<select name="kind">${options.map(k=>`<option value="${k}">${esc(data.rights[k])}</option>`).join('')}</select></label>
      <div id="dutyParam"></div>`,'预览操作',async f=>{
        const d=Object.fromEntries(f);
        if(d.kind==='capacity')d.value=Number(d.value);
        const plan=await post('plan',d);
        review(plan);return false;
      });
    const fields=$('#fields');
    const change=()=>{
      const kind=fields.querySelector('[name=kind]').value;
      const n=devices.find(r=>r.id===fields.querySelector('[name=node]').value);
      let html='';
      if(kind==='capacity')html=`<label>并发上限（1 至 ${n.ceiling}）<input type="number" min="1" max="${n.ceiling}" name="value" required></label>`;
      if(kind==='agent.add')html='<label>新智能体 ID<input name="value" required maxlength="64" pattern="[a-z][a-z0-9_\\-]*"></label>';
      if(kind==='model.set'||kind.startsWith('skill.')){
        const values=kind==='model.set'?n.models:n.skills.filter(x=>x.enabled===(kind==='skill.disable')).map(x=>x.name);
        html=`<label>${kind==='model.set'?'模型':'技能'}<select name="value" required><option value="">${values.length?'请选择':'无可选项，请核对设备清单及授权'}</option>${select(values)}</select></label>`;
      }
      $('#dutyParam').innerHTML=html;
    };
    fields.querySelectorAll('select').forEach(e=>e.onchange=change);
    change();
  }
  function action(op,id){
    if(op==='track'){
      if(!data.policy.enabled||!allowed().length)return settings();
      edit('新建跟踪',`<label>设备<select name="node">${deviceList()}</select></label>
        <label>何时汇报<select name="condition"><option value="">按固定间隔</option>
        ${Object.entries(data.conditions).map(([k,v])=>'<option value="'+esc(k)+'">'+esc(v)+'时</option>').join('')}</select></label>
        <label id="goalInterval">汇报间隔（分钟）<select name="interval">${select(data.intervals,15)}</select></label>
        <p id="goalExplain" hidden>每 ${data.policy.interval} 秒巡检。连续两轮收到符合条件的新心跳后结束。达成、暂停或到期时在值班对话汇报。补传清空不代表外部业务成功。</p>
        <label>最长跟踪时间（小时）<input name="hours" type="number" min="1" max="720" value="24" required></label>`,
        '开始跟踪',f=>save('track',{node:f.get('node'),hours:+f.get('hours'),...(f.get('condition')?{condition:f.get('condition')}:{interval:+f.get('interval')})}));
      const condition=$('#fields [name=condition]');
      condition.onchange=()=>{
        $('#goalInterval').hidden=!!condition.value;
        $('#goalExplain').hidden=!condition.value;
      };
      return;
    }
    if(op==='forget')return edit('忘记偏好','<p>将从个人记忆中删除此条偏好。已发送的内容不会撤回。</p>','确认忘记',()=>save('forget',{id}));
    if(op==='incident'){
      const r=data.incidents.find(x=>x.id===id),take=!r.owner;
      return edit(take?'人工接管':'交回值班',`<p>${esc(r.scope||'调度端')} · ${esc(r.label)}</p>
        <p>${take?'接管设备事件期间，助手停止对该设备发起自动核验。已下发操作及独立自愈策略不受影响。':'交回后，助手将根据值班策略继续跟进。'}</p>`,
        '确认',()=>save('incident',{id,revision:r.revision,take}));
    }
    const g=data.goals.find(g=>g.id===id);
    const state=op==='finish'?'done':op==='interval'?g.state:g.state==='paused'?'active':'paused';
    edit('管理跟踪 · '+g.node,op==='interval'?`<label>间隔（分钟）<select name="interval">${select(data.intervals,g.interval)}</select></label>`:
      '<p>确认'+({done:'结束',paused:'暂停',active:'恢复'})[state]+'跟踪？</p>','确认',
      f=>save('goal',{id,revision:g.revision,state,...(g.condition?{}:{interval:+f.get('interval')||g.interval})}));
  }
  el('Reload').onclick=load;
  el('Settings').onclick=()=>live()&&data&&settings();
  el('Action').onclick=()=>live()&&data&&operation();
  el('Clear').onclick=()=>live()&&edit('清空本人对话','<p>未确认的提议会一起清除。保留个人记忆、跟踪计划和运维审计。</p>',
    '确认清空',()=>save('clear',{confirm:true}));
  panel.addEventListener('click',e=>{
    const b=e.target.closest('button');
    if(!b||!data||!live())return;
    const {tab,duty,id,prompt}=b.dataset;
    if(tab){mode=tab;rows();}
    if(duty)action(duty,id);
    if(prompt){form.elements.text.value=prompt;form.elements.text.focus();}
  });
  form.onsubmit=async e=>{
    e.preventDefault();
    if(!live()||!data||acting)return;
    const text=form.elements.text.value;
    const submit=form.querySelector('button');
    submit.disabled=true;submit.textContent='处理中…';
    try{
      const r=await post('chat',{text,askModel:form.elements.model.checked});
      if(form.elements.text.value===text)form.elements.text.value='';
      form.elements.model.checked=false;
      await load();
      if(!current())return;
      el('Thread').scrollTop=el('Thread').scrollHeight;
      if(r.plan)review(r.plan);
    }catch(e){if(current())el('Status').textContent=e.message;}
    finally{submit.disabled=false;submit.textContent='发送';}
  };
  panel.refreshDuty=()=>{
    if(!live())el('Status').textContent='已离线，操作已暂停。';
    else if(Date.now()>=next)void load();
  };
  void load();
}
