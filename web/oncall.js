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
  let topic='main',run,switching=false;
  const drafts=new Map();
  let data,refreshing=false,acting=false,next=0,generation=0,mode='events';
  const allowed=()=>data.devices.filter(n=>data.policy.scope.some(s=>s.id===n.id&&s.identity===n.identity));
  const deviceList=()=>allowed().map(n=>`<option value="${esc(n.id)}">${esc(label(n))} · ${n.online?'在线':'离线'}</option>`).join('');
  const names={events:'值班事件',goals:'持续跟踪',jobs:'执行中',reports:'部门日报',activity:'活动记录',notes:'个人记忆'};
  panel.innerHTML=`<div id="duty">
    <section class="panel dcSection">
      <div class="dcLine"><h2>值班助手</h2><div class="dcActions">
        <button id="dutyReload">${icon('refresh')}刷新值班状态</button>
        <button id="dutyModel">模型接入</button>
        <button id="dutySettings" class="primary">${icon('controls')}权限与巡检</button></div></div>
      <div id="dutyStats"></div><div id="dutyConnection"></div><div id="dutyModes" class="dcActions"></div><div role="status" id="dutyStatus">正在读取值班状态…</div>
    </section>
    <div class="dutyGrid">
      <section class="panel dcSection">
        <div class="dcLine"><h3>值班对话</h3><div class="dcActions"><button id="dutyAction">发起操作</button><button id="dutyClear">清空对话</button></div></div>
        <div id="dutyTopicBar"><select id="dutyTopics" aria-label="当前值班会话"></select>
          <button id="dutyNew">新建</button><button id="dutyEdit">设置</button><button id="dutyFind">搜索</button></div>
        <div id="dutyThread" aria-live="polite"></div>
        <div id="dutyFailed" role="alert"></div>
        <div id="dutyPrompt" class="dcActions"></div>
        <form id="dutyForm"><textarea name="text" rows="3" maxlength="500" required aria-label="发给值班助手" placeholder="描述要跟踪的设备、配置或操作，请勿输入密码或令牌"></textarea>
          <div class="dcLine"><label class="dutyBox"><input type="checkbox" name="model" autocomplete="off" aria-describedby="dutyPrivacy">本次请模型分析</label>
          <div class="dcActions">
          <input type="file" id="dutyFile" accept=".png,.jpg,.jpeg,.csv,.txt,.md,.json" hidden>
          <button type="button" id="dutyAttach">附件</button><button type="button" id="dutyStop" hidden>停止生成</button>
          <button type="submit" class="primary">发送</button></div></div>
          <div id="dutyFileInfo" hidden><span></span> <button type="button" id="dutyRemove">移除</button></div>
          <small id="dutyPrivacy" aria-live="polite"></small></form>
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
    const count={jobs:data.pending.length,events:incidents.length,goals:goals.filter(g=>g.state!=='done').length,notes:notes.length};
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
    if(mode==='jobs')body=data.pending.map(r=>`<article><a href="#commands/${esc(r.id)}">${esc(r.node)} · ${esc(data.rights[r.kind]||r.kind)}</a>
      <small>${states[r.status]} · ${when(r.createdAt)}</small></article>`).join('')||'<p>本人暂无待完成操作，历史回执请查看活动记录。</p>';
    if(mode==='reports'){
      const {enabled,due,history,calendar:c}=data.reports;
      body=`<div class="dcLine"><b>${!enabled?'未开启':!data.policy.enabled?'随值班暂停':c.time+' · '+esc(c.zone)}</b>${button('schedule','','汇报设置')}</div>
        <small>${due&&data.policy.enabled?'下次预计 '+when(due)+'（浏览器时间）':'仅发送到本人总览。'}</small>`+
        history.map((r,i)=>`<article>${esc(r.summary)}<small>${esc(r.zone)} · 送达 ${when(r.at)}</small>${button('report',String(i),'查看明细')}</article>`).join('');
    }
    if(mode==='notes')body='<p>输入「记住 优先汇报离线设备」保存个人偏好。仅在值班开启、共享上下文且请模型分析时用于辅助回答，不能作为授权。</p>'+
      notes.map(r=>`<article>${esc(r.note)}<div class="dcLine"><small>${when(r.at)}</small>${button('forget',r.id,'忘记')}</div></article>`).join('');
    if(mode==='activity')body=activity.map(a=>`<article>
      <small>${when(a.at)} · ${esc(a.actor)}</small>${esc(a.note)}
      ${a.operation?'<small>操作号 '+esc(a.operation)+' · '+(states[a.status]||'请核对历史记录')+'</small>':''}</article>`).join('')||'<p>暂无活动。</p>';
    update(el('Rows'),body);
  }
  function draw(){
    const {policy:s,checked,fault,incidents,goals,messages,devices}=data;
    const count=allowed().length;
    const running=s.enabled&&!fault&&checked&&data.now-checked<s.interval*2500;
    update(el('Stats'),[[!s.enabled?'已暂停':running?'巡检中':checked||fault?'巡检异常':'等待首检','上次巡检 '+when(checked)],
      [count+' 台','纳入值班 · 每 '+s.interval+' 秒'],[incidents.filter(r=>!r.owner).length+' 项','待接管事件'],
      [goals.filter(g=>g.state==='active').length+' 项','持续跟踪']].map(([v,k])=>`<div><b>${v}</b><small>${k}</small></div>`).join(''));
    el('Status').textContent=!live()?'连接中断，数据可能过期':count!==s.scope.length?'设备身份已变化，请重新核对授权范围。':
      !s.enabled?'巡检已暂停。请在「权限与巡检」选择设备和允许的操作。':fault?'上轮巡检异常，请核对调度端。':
      '已选 '+s.grants.length+' 项权限 · 连续 '+s.threshold+' 次异常后提醒 · '+(s.digest?'自动研判已开启':'自动研判已关闭');
    const m=data.modelAccess,c=m.current,h=m.health;
    const health=m.source==='locked'?'凭据无法解密':!c?'未接入模型 · 本地处理':h.error||h.testError?'上次检查异常':h.success||h.test?'最近检查通过':'已配置 · 待核验';
    el('Connection').textContent=(c?m.providers[c.kind].label+' · '+c.model+' · ':'')+health+(c?' · '+(s.enabled&&s.share?'可附带上下文':'可单次提问'):'');
    update(el('Modes'),'<strong>常用模式</strong>'+Object.entries(data.modes).map(([id,v])=>
      '<button data-preset="'+id+'" aria-pressed="'+(data.mode===id)+'" title="'+esc(v.hint)+'">'+esc(v.label)+'</button>').join('')+
      (data.mode==='custom'?'<small>当前为自定义</small>':''));
    const first=allowed()[0]?.id||devices[0]?.id;
    const prompts=['查看值班情况','查看权限',...(first?[count?'跟踪 '+first+' 每15分钟 持续24小时':'纳入值班 '+first]:[]), '授权助手调整并发','检查模型配置差异','组建市场调研部门，配置五个不同岗位的智能体'];
    update(el('Prompt'),prompts.map(q=>`<button type="button" data-prompt="${esc(q)}">${esc(q)}</button>`).join(''));
    update(el('Topics'),data.threads.map(t=>`<option value="${esc(t.id)}" ${t.id===topic?'selected':''}>${t.pinned?'置顶 · ':''}${esc(t.title)} · ${t.count}</option>`).join(''));
    el('Topics').value=topic;
    conversation(messages);
    showScope();
    rows();
  }
  function cards(msg){
    const names=msg.question.split(/[^\w-]+/);
    const device=data.facts.nodes.find(x=>names.includes(x.id));
    const list=device?[device]:data.facts.nodes;
    const meter=(k,v)=>Number.isFinite(v)?`<label>${k}<meter min="0" max="100" value="${v}"></meter> ${Math.round(v)}%</label>`:'';
    return list.length?`<div class="dutyCards"><small>当前设备状态 · ${when(data.now)}${list.length>4?' · 显示前 4 台':''}</small>`+
      list.slice(0,4).map(n=>{
        const r=data.devices.find(x=>x.id===n.id);
        if(!r)return '';
        return `<article><a href="#nodes/${esc(n.id)}">${esc(label(r))}</a> · ${!n.online?'离线':n.paused?'暂停接单':n.maintenance?'维护中':n.gateway?'在线':'网关异常'}
          <small>并发 ${n.active} / ${n.slots} · 默认模型 ${esc(r.model||'未上报')}</small>${n.online?meter('CPU',r.cpu)+meter('内存',r.memory):''}
          ${data.policy.enabled&&data.policy.grants.length?button('operate',n.id,'发起操作'):''}</article>`;
      }).join('')+(list.length>4?'<a href="#nodes">查看全部设备</a>':'')+'</div>':'';
  }
  function schedule(){
    const {calendar:c,revision,enabled}=data.reports;
    const zones=[...new Set([c.zone,'Asia/Shanghai','UTC',Intl.DateTimeFormat().resolvedOptions().timeZone,...(Intl.supportedValuesOf?.('timeZone')||[])])];
    edit('部门日报设置',`<div class="dutyEditor">
      ${check('enabled','yes','开启个人汇报',enabled)}
      <label>发送时间<input required type="time" name="time" value="${esc(c.time)}"></label>
      <label>统计与发送时区<select name="zone">${select(zones,c.zone)}</select></label>
      <div class="dcActions">${Array.from('一二三四五六日',(day,i)=>check('days',String(i+1),'周'+day,c.days.includes(i+1))).join('')}</div>
      <p>按执行记录汇总各部门前一个自然日的工作。保留最近 30 份，只发到本人值班总览。巡检暂停时暂不发送，恢复时只补最近一期。</p></div>`,
      '保存',f=>save('briefing',{revision,enabled:f.has('enabled'),calendar:{zone:f.get('zone'),time:f.get('time'),days:f.getAll('days').map(Number)}}));
  }
  async function report(r){
    if(!r||busy())return;
    try{
      const v=await post('report',{date:r.date,zone:r.zone});
      const max=Math.max(1,...v.details.map(d=>d.completed));
      info('部门日报 · '+v.date,`<p>${esc(v.summary)} · ${esc(v.zone)}</p><div class="dutyReports">`+
        v.details.map(d=>`<article><b>${esc(d.name)}${d.id&&d.name!==d.id?' · '+esc(d.id):''}</b>
        <progress value="${d.completed}" max="${max}"></progress><small>完成 ${d.completed} 项 · 失败 ${d.failed} 次 · 结果不明 ${d.uncertain} 次</small></article>`).join('')+
        '</div><p>柱长按完成数对比。重试按次统计，未运行的排队或取消任务不计入。</p>');
    }catch(e){if(current())toast(e.message);}
  }
  function conversation(messages,pending='',force=false){
    const thread=el('Thread'),end=thread.scrollHeight-thread.scrollTop-thread.clientHeight<36;
    const latest=messages.findLast(m=>m.source==='status');
    const history=messages.map(m=>`<div class="dutyQ" data-turn="${m.seq}">${esc(m.question)}${m.attachment?'<small>附件 · '+esc(m.attachment)+'</small>':''}</div><div class="dutyA">${esc(m.answer)}${m===latest?cards(m):m.source==='alignment'?'<a href="#models/alignment">查看完整修改方案与批量预览</a>':m.source==='report'?button('reports','','查看部门日报'):''}${m.source==='analysis'?'<button type="button" class="dutyRetry" data-retry="'+m.seq+'">重新生成</button>':''}${m.at?'<small>'+when(m.at)+'</small>':''}</div>`).join('');
    const waiting=pending?`<div class="dutyQ">${esc(pending)}</div><div class="dutyA" id="dutyPending" role="status">值班助手正在处理…</div>`:'';
    update(thread,history+waiting||
      '<div class="dutyA">可以说「等 mini-01 恢复接单后告诉我」，或直接说「把 mini-01 并发上限调到 3」。操作与授权变更会先显示预览。</div>');
    if(force||end)thread.scrollTop=thread.scrollHeight;
  }
  const ask=form.elements.model,submit=form.querySelector('[type=submit]');
  function showScope(){
    if(!data)return;
    const {connected,policy:s,modelAccess:m}=data;
    const setup=ask.checked&&!connected;
    submit.formNoValidate=setup;
    if(!submit.disabled)submit.textContent=setup?'配置模型':'发送';
    el('Privacy').textContent=!connected?
      (m.source==='locked'?'凭据无法解密。':'尚未接入独立值班模型。')+(setup?'先配置模型，保留问题，不会自动发送。':'可勾选后配置，或直接使用本地指令。'):
      !ask.checked?'默认本地处理。勾选仅对本次自由提问生效，明确指令始终在本地处理。':
      '本次发给 '+m.current.model+(m.current.backup?'（备用 '+m.current.backup+'）':'')+
      (s.enabled&&s.share?'，附带设备摘要、权限、最近 4 轮对话和最多 10 条偏好。':'，只发送当前问题，不附带设备信息、对话或偏好。')+
      '明确指令仍在本地处理。';
    if(ask.checked&&connected&&(data.current.prompt||data.current.persona!=='default'))
      el('Privacy').textContent+=' 同时发送「'+data.personas[data.current.persona].name+'」的表达偏好与本会话自定义提示。';
    const file=el('File').files[0];
    el('FileInfo').hidden=!file;
    el('FileInfo').querySelector('span').textContent=file?.name||'';
    if(file)el('Privacy').textContent=(!ask.checked?'请先勾选本次模型分析。':el('Privacy').textContent)+
      ' 附件内容会发给所选模型，仅做分析。历史保留文件名、问题和回答，回答可能引用原文。请移除隐私或敏感信息。';
  }
  ask.onchange=showScope;
  async function load(){
    if(!live()||refreshing||acting||switching||submit.disabled)return;
    refreshing=true;
    const n=++generation;
    try{
      const v=await request('oncall/view',{thread:topic});
      if(current()&&n===generation){
        const changed=data&&(data.revision!==v.revision||data.modelAccess.revision!==v.modelAccess.revision||data.current.revision!==v.current.revision);
        const reset=ask.checked&&changed;
        if(reset)ask.checked=false;
        data=v;draw();
        if(reset)el('Status').textContent='会话、值班策略或模型已变更，请核对后重新勾选。';
      }
    }catch(e){if(current()){el('Status').textContent=e.message;if(e.status===404&&topic!=='main')await switchTo('main');}}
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
      ${plan.items?'<ol class="dutyBatch">'+plan.items.map(t=>'<li>'+esc(t)+'</li>').join('')+'</ol><p>提交前逐台核验，任一项不符整批不提交。设备执行结果分别记录。</p>':''}
      ${plan.kind==='staff.provision'?'<p>确认后立即登记部门和岗位。整机转入会使绑定原部门的配置、对话和授权需要复核。后续如创建失败，不会自动撤销组织变更。</p>':''}
      <p>${plan.model?'模型提议，请核对设备和操作。':''}仅本次有效，过期时间 ${when(plan.expires)}。</p>`,
      plan.policy?'确认变更':'确认执行',async()=>save('confirm',{id:plan.id,confirmed:true}));
  }
  function modelEditor(){
    const {revision:policyRevision,modelAccess:m}=data;
    const {revision,current:c,health:h,providers}=m;
    const native=m.source==='env',locked=m.source==='locked';
    const secure=window.isSecureContext||['127.0.0.1','localhost','[::1]'].includes(location.hostname);
    const kind=c?.kind||'compatible';
    const apiTypes=['compatible','openai','deepseek'];
    const route=apiTypes.includes(kind)?'api':kind;
    const state=locked?'已保存的配置无法解密，模型已停用。请核对调度端快照密钥或重新接入。':
      native?'当前由调度端环境变量提供。网页不会读取原令牌，可另存独立配置。':
      m.source==='disabled'?'已停用模型，继续本地处理。':c?'已在后台配置。密钥只写入，不回显。':'尚未接入模型，不影响本地巡检和明确指令。';
    const testIssue=h.testError||h.error;
    const body=`<div class="dutyEditor dutyModelEditor">
      <div class="dmState"><b>${esc(c?.model||'本地处理')}</b><p>${esc(state)}</p>
        <small>${m.updated?'最近修改 '+when(m.updated)+' · '+esc(m.actor):''}</small>
        ${c?`<small>最近核验 ${when(h.test)} · ${h.test?h.testError?'未通过':'通过 · '+h.testMs+' ms':'本次启动后未核验'}</small>
        <small>最近调用 ${when(h.at)} ${h.at?' · '+esc(h.model)+' · '+h.ms+' ms':''}</small>
        <small>本次运行 · ${h.calls} 次请求 · ${h.failures} 次失败 · ${h.fallbacks} 次备用 · ${h.metered?h.tokens+' Token（'+h.metered+' 次有用量）':'用量未上报'}</small>
        ${testIssue?'<p class="error">'+esc(testIssue)+'</p>':''}
        ${m.cooldown>data.now?'<p>主模型冷却至 '+when(m.cooldown)+'</p>':''}
        <button type="button" id="dmVerify">核验当前配置</button>`:''}
      </div>
      ${!secure?'<p class="error">请从本机回环地址或可信 HTTPS 管理台配置模型。</p>':''}
      ${!m.canStore?'<p class="error">调度端未配置有效的 SNAPSHOT_KEY，暂时无法加密保存。请在部署环境设置后重启调度服务。</p>':''}
      <p>巡检、告警和跟踪由 ClawPool 负责。以下方式都能提供问答与研判，均不会自动获得设备操作权限。</p>
      <label>接入方式<select name="route">
        <option value="api">模型 API（直连或网关）</option>
        <option value="ollama">本地 Ollama</option>
        <option value="openclaw">独立 OpenClaw Gateway</option>
      </select></label>
      <label id="dmEndpoint">服务地址预设<select name="provider">${apiTypes.map(id=>'<option value="'+id+'" '+(id===kind?'selected':'')+'>'+esc(providers[id].label)+'</option>').join('')}</select></label>
      <p id="dmHelp"></p>
      <details id="dmGuide">
        <summary>第一次使用，如何接入独立 Gateway？</summary>
        <ol>
          <li>在隔离的系统账号或主机上单独配置 OpenClaw。参考项目的 observability/observer.example.json，只保留 ops-observer，配置模型和专用 Gateway 令牌，启用 Chat Completions。</li>
          <li>填写调度端可达的独立地址。原生同机示例 http://127.0.0.1:19789。Docker Desktop 访问宿主机可尝试 http://host.docker.internal:19789，需验证能否访问。远端用可信 HTTPS。</li>
          <li>填写专用令牌，点「读取模型列表」核对 openclaw/ops-observer，再测试并保存。发现其他智能体会停止发送。不要复用执行机的令牌或端口。</li>
        </ol>
      </details>
      <label>API 基址<input name="base" type="url" maxlength="320" required spellcheck="false" placeholder="https://…/v1"></label>
      <label id="dmKey"><span>专用 API 密钥或 Gateway 令牌</span><input name="secret" type="password" autocomplete="new-password" maxlength="1024" spellcheck="false"></label>
      <div class="dcActions"><button type="button" id="dmList">读取模型列表</button><small id="dmFound"></small></div>
      <datalist id="dmOptions"></datalist>
      <label>主模型 ID<input name="mainModel" list="dmOptions" maxlength="160" required placeholder="读取列表后选择，也可直接填写"></label>
      <label id="dmBackup">备用模型 ID（可选）<input name="backup" list="dmOptions" maxlength="160" placeholder="同一服务下已批准的模型"></label>
      <label>单次响应超时（秒）<input name="timeout" type="number" min="5" max="60" value="${c?.timeout||25}" required></label>
      <p id="dmRetry">仅在限流或服务器错误时尝试一次同服务备用模型，主模型冷却 60 秒。超时或认证失败不重发。未填写备用模型时保留本地处理。</p>
      <p>测试和保存会向所选模型各发送一次固定检查问题，可能产生费用。不会提交设备、对话或偏好。保存后即可按次提问。上下文共享和自动研判会关闭，如有需要请在「权限与巡检」开启。</p>
      <div class="dcActions"><button type="button" id="dmTest">测试填写的配置</button>
      ${c||locked?'<button type="button" id="dmRemove">停用并移除</button>':''}
      ${m.hasEnvironment&&!native?'<button type="button" id="dmRestore">恢复环境变量配置</button>':''}</div>
      <p id="dmResult" role="status" aria-live="polite"></p></div>`;
    const send=(action,config)=>post('model',{action,revision,policyRevision,config,confirmed:['apply','remove','inherit'].includes(action)});
    let checking=false;
    edit('值班模型接入',body,'核验并保存',async()=>{
      if(checking)return false;
      if(!secure||!m.canStore)throw Error('请核对管理台连接与加密设置');
      const input=read();
      if(!confirm('核验并保存 '+input.model+'，并关闭上下文共享与自动研判？'))return false;
      const r=await send('apply',input);
      secret.value='';
      await load();
      return r.note;
    });
    const root=$('.dutyModelEditor'),field=name=>root.querySelector('[name="'+name+'"]');
    const provider=field('provider'),base=field('base'),secret=field('secret'),main=field('mainModel'),backup=field('backup');
    const options=$('#dmOptions'),result=$('#dmResult'),found=$('#dmFound');
    const method=field('route');
    method.value=route;
    const selected=()=>method.value==='api'?provider.value:method.value;
    const keep=()=>!!(c?.hasKey&&m.source==='web'&&selected()===c.kind&&base.value.trim()===c.base);
    function hint(){
      secret.placeholder=keep()?'已保存，留空沿用，输入新值轮换':'请填写专用凭据';
      secret.required=selected()!=='ollama'&&!keep();
    }
    const read=()=>({kind:selected(),base:base.value.trim(),model:main.value.trim(),backup:backup.value.trim(),
      timeout:Number(field('timeout').value),secret:secret.value,keep:!secret.value&&keep()});
    const reset=()=>{
      options.replaceChildren();found.textContent='';result.textContent='';secret.value='';hint();
    };
    function changeKind(first=false){
      const id=selected(),v=first&&c?c:providers[id];
      $('#dmEndpoint').hidden=method.value!=='api';
      $('#dmRetry').hidden=id==='openclaw';
      base.value=v.base;main.value=v.model;backup.value=v.backup||'';
      base.readOnly=id==='openai'||id==='deepseek';
      main.readOnly=id==='openclaw';
      $('#dmKey').hidden=id==='ollama';$('#dmBackup').hidden=id==='openclaw';
      $('#dmGuide').hidden=id!=='openclaw';
      base.placeholder=id==='openclaw'?'https://observer.example.com':'https://…/v1';
      $('#dmKey span').textContent=id==='openclaw'?'专用 Gateway 令牌（32–256 位）':'专用 API 密钥';
      $('#dmHelp').textContent=id==='openclaw'?'ops-observer 是专用智能体，需另行配置。这里只连接已有的独立实例。底层模型、密钥及备用策略在独立实例管理。':
        id==='ollama'?'由本机 Ollama 推理，无需 API 密钥。仅限本地 11434 端口。Docker Desktop 访问宿主机用 host.docker.internal，原生部署可用 127.0.0.1。':
        id==='compatible'?'填写支持 Chat Completions 的 API 基址和专用密钥。直连填提供商地址和模型 ID。经 LiteLLM 转发时，填网关地址、调用密钥和模型别名。路由与预算由网关管理。':
        '直连 '+providers[id].label+' 官方服务，地址已固定。使用该平台的专用 API 密钥和模型 ID，无需另装网关。';
      reset();
    }
    changeKind(true);
    method.onchange=provider.onchange=()=>changeKind();
    base.oninput=reset;
    secret.oninput=()=>{hint();options.replaceChildren();found.textContent='';};
    root.oninput=()=>{result.textContent='';};
    const saveButton=$('#save');
    saveButton.disabled=!secure||!m.canStore;
    if(!secure)root.querySelectorAll('button,input,select').forEach(x=>x.disabled=true);
    for(const [button,action] of [['dmVerify','verify'],['dmTest','test'],['dmList','list']]){
      const b=$('#'+button);
      if(!b)continue;
      b.onclick=async()=>{
        if(checking||!live())return;
        const input=read();
        if(action!=='list'&&!confirm('向'+(action==='verify'?'当前配置':'填写的模型')+'发送固定测试问题？该请求可能产生费用。'))return;
        checking=true;
        const fields=[...root.querySelectorAll('button,input,select')];
        fields.forEach(x=>x.disabled=true);saveButton.disabled=true;
        result.textContent='正在检查…';result.className='';
        try{
          const r=await send(action,action==='verify'?undefined:input);
          result.textContent=r.note;
          if(r.models){
            options.replaceChildren(...r.models.map(id=>new Option(id,id)));
            found.textContent=r.models.length+' 个模型 · 在下方选择';
            if(!main.value&&r.models.length===1)main.value=r.models[0];
          }
          if(action==='verify')await load();
        }catch(e){
          result.className='error';result.textContent=e.message;
          if(action==='verify')await load();
        }finally{
          checking=false;
          if(root.isConnected){fields.forEach(x=>x.disabled=false);saveButton.disabled=!m.canStore;}
        }
      };
    }
    for(const [button,action] of [['dmRemove','remove'],['dmRestore','inherit']]){
      const b=$('#'+button);
      if(!b)continue;
      b.onclick=()=>edit(action==='remove'?'停用值班模型':'恢复环境变量配置',
        '<p>将删除当前后台保存的配置并关闭上下文共享和自动研判，保留本地值班和设备权限。'+
        (action==='remove'?'环境变量也会停用，源文件保持不变。':'将先核验环境配置，可能产生模型费用。')+'</p>',
        '确认变更',()=>save('model',{action,revision,policyRevision,confirmed:true}));
    }
  }
  function settings(selected=''){
    const {devices,policy:s,revision,rights,connected}=data;
    edit('权限与巡检',`<div class="dutyEditor">
      <label>常用模式<select id="dutyPreset"><option value="custom">自定义</option>
      ${Object.entries(data.modes).map(([id,v])=>'<option value="'+id+'" '+(id===data.mode?'selected ':'')+(v.share&&!connected?'disabled':'')+'>'+esc(v.label)+(v.share&&!connected?'（需接入模型）':'')+'</option>').join('')}</select></label>
      <p id="dutyHint">${esc(data.modes[data.mode]?.hint||'按下方勾选项保存。')}</p>
      <p>选择模式会替换下方巡检、权限与模型开关。保留设备选择和总开关，可继续修改，保存后生效。</p>
      ${check('enabled','1','开启后台值班',s.enabled)}
      <label>巡检间隔（秒）<select name="interval">${select([30,60,120,300],s.interval)}</select></label>
      <label>连续异常几次后告警<input type="number" name="threshold" required min="1" max="10" value="${s.threshold}"></label>
      <h3>设备范围</h3><p>勾选项共用下方权限。换机或转部门后需重新勾选。暂停值班或移出范围会暂停相关跟踪。</p>
      <div class="dutyChoices">${devices.map(n=>check('scope',n.id,label(n),s.scope.some(r=>r.identity===n.identity))).join('')||'暂无已上报身份的正式设备'}</div>
      <h3>允许的操作</h3><p>自动核验需同时勾选核验设备。同一事件最多一次，其他操作逐次确认。执行机原有授权继续生效。</p>
      <p>组建部门需同时勾选「创建智能体」。新部门只能使用范围内符合条件的未分部门设备。每次须先确认设备与岗位。</p>
      <div class="dutyChoices">${Object.entries(rights).map(([k,v])=>check('grants',k,v,s.grants.includes(k))).join('')}</div>
      <div class="dcLine"><h3>模型分析</h3><button type="button" id="dmJump">模型接入</button></div>
      <p>${esc(el('Connection').textContent)}</p>
      ${connected?check('share','1','值班期间，手动提问附带设备摘要、权限、最近对话和偏好',s.share)+
        check('digest','1','异常时自动发送摘要研判（最多每小时一次）',s.digest):'<p>请先接入独立 OpenClaw 或直接使用模型服务。</p>'}
      <p>无需开启共享即可单次提问。自动研判会发送设备 ID、异常和队列统计。分析建议不会自动执行。暂停值班不会停止已下发的操作或独立的设备自愈策略。</p>
      </div>`,'保存值班策略',async f=>{
        const policy={enabled:f.has('enabled'),threshold:+f.get('threshold'),interval:+f.get('interval'),
          grants:f.getAll('grants'),scope:devices.filter(n=>f.getAll('scope').includes(n.id)).map(({id,identity})=>({id,identity})),
          share:f.has('share'),digest:f.has('digest')};
        const added=policy.grants.filter(k=>!s.grants.includes(k)).map(k=>rights[k]);
        const removed=s.grants.filter(k=>!policy.grants.includes(k)).map(k=>rights[k]);
        const changes=[added.length?'新增 '+added.join('、'):'',removed.length?'取消 '+removed.join('、'):'',
          policy.share?'值班期间共享上下文 · '+data.modelAccess.current.model:'单次提问不共享上下文',policy.digest?'允许自动发送异常摘要':''].filter(Boolean);
        if(!confirm((policy.enabled?'启用值班':'保持暂停')+' · '+policy.scope.length+' 台。'+changes.join('。')+'。确认保存？'))return false;
        return save('settings',{policy,revision});
      });
    const preset=$('#dutyPreset'),editor=$('.dutyEditor');
    const input=name=>editor.querySelector('[name="'+name+'"]');
    const apply=()=>{
      const v=data.modes[preset.value];
      if(!v)return;
      input('interval').value=v.interval;input('threshold').value=v.threshold;
      for(const box of editor.querySelectorAll('[name=grants]'))box.checked=v.grants.includes(box.value);
      if(connected){input('share').checked=!!v.share;input('digest').checked=!!v.digest;}
    };
    editor.onchange=e=>{
      if(e.target===preset)apply();
      else if(['interval','threshold','grants','share','digest'].includes(e.target.name))preset.value='custom';
      if(e.target.name==='share'&&!e.target.checked)input('digest').checked=false;
      if(e.target.name==='digest'&&e.target.checked)input('share').checked=true;
      $('#dutyHint').textContent=data.modes[preset.value]?.hint||'按下方勾选项保存。';
    };
    if(selected){preset.value=selected;apply();$('#dutyHint').textContent=data.modes[selected].hint;}
    $('#dmJump').onclick=()=>{
      if(confirm('离开权限编辑并进入模型接入？当前未保存的修改会放弃。'))modelEditor();
    };
  }
  function operation(preferred){
    const options=data.policy.grants.filter(k=>!['auto.probe','staff.provision'].includes(k));
    if(!data.policy.enabled||!allowed().length||!options.length)return settings();
    const devices=allowed();
    edit('发起设备操作',`<label>首台设备<select name="node">${deviceList()}</select></label>
      ${devices.length>1?'<details id="dutyMore"><summary>批量选择其他设备</summary><div class="dutyChoices">'+devices.map(n=>check('also',n.id,label(n),false)).join('')+'</div></details>':''}
      <label>操作<select name="kind">${options.map(k=>`<option value="${k}">${esc(data.rights[k])}</option>`).join('')}</select></label>
      <div id="dutyParam"></div>`,'预览操作',async f=>{
        const d=Object.fromEntries(f),nodes=[d.node,...f.getAll('also')];
        delete d.also;
        if(nodes.length>1){d.nodes=nodes;delete d.node;}
        if(d.kind==='capacity')d.value=Number(d.value);
        const plan=await post('plan',d);
        review(plan);return false;
      });
    const fields=$('#fields');
    const change=()=>{
      const kind=fields.querySelector('[name=kind]').value;
      const n=devices.find(r=>r.id===fields.querySelector('[name=node]').value);
      const selected=[n];
      for(const option of fields.querySelectorAll('[name=also]')){
        option.disabled=option.value===n.id;
        if(option.disabled)option.checked=false;
        else if(option.checked)selected.push(devices.find(x=>x.id===option.value));
      }
      if($('#dutyMore'))$('#dutyMore summary').textContent='批量选择其他设备 · 共 '+selected.length+' 台';
      const ceiling=Math.min(...selected.map(r=>r.ceiling));
      let html='';
      if(kind==='capacity')html=`<label>并发上限（1 至 ${ceiling}）<input type="number" min="1" max="${ceiling}" name="value" required></label>`;
      if(kind==='agent.add')html='<label>新智能体 ID<input name="value" required maxlength="64" pattern="[a-z][a-z0-9_\\-]*"></label>';
      if(kind==='model.set'||kind.startsWith('skill.')){
        const choices=r=>kind==='model.set'?r.models:r.skills.filter(x=>x.enabled===(kind==='skill.disable')).map(x=>x.name);
        const values=choices(n).filter(v=>selected.every(r=>choices(r).includes(v)));
        html=`<label>${kind==='model.set'?'模型':'技能'}<select name="value" required><option value="">${values.length?'请选择':'无可选项，请核对设备清单及授权'}</option>${select(values)}</select></label>`;
      }
      $('#dutyParam').innerHTML=html;
    };
    if(preferred)fields.querySelector('[name=node]').value=preferred;
    fields.querySelectorAll('select,[name=also]').forEach(e=>e.onchange=change);
    change();
  }
  function action(op,id){
    if(op==='operate')return operation(id);
    if(op==='reports'){mode='reports';rows();el('Rows').scrollIntoView({block:'nearest'});return;}
    if(op==='schedule')return schedule();
    if(op==='report')return report(data.reports.history[+id]);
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
  el('Model').onclick=()=>live()&&data&&modelEditor();
  el('Settings').onclick=()=>live()&&data&&settings();
  el('Action').onclick=()=>live()&&data&&operation();
  el('Clear').onclick=()=>live()&&data&&!acting&&!submit.disabled&&edit('清空当前会话 · '+data.current.title,'<p>未确认的提议会一起清除。保留个人记忆、跟踪计划和运维审计。</p>',
    '确认清空',async()=>{const result=await save('clear',{confirm:true,thread:topic,revision:data.current.revision});el('Failed').replaceChildren();return result;});
  panel.addEventListener('click',e=>{
    const b=e.target.closest('button');
    if(!b||!data||!live())return;
    const {tab,duty,id,prompt}=b.dataset;
    if(tab){mode=tab;rows();}
    if(b.dataset.preset){
      if(data.modes[b.dataset.preset].share&&!data.connected){modelEditor();return;}
      settings(b.dataset.preset);
    }
    if(duty)action(duty,id);
    if(b.dataset.retry&&!submit.disabled){
      const msg=data.messages.find(m=>m.seq===+b.dataset.retry);
      if(!msg||msg.source!=='analysis')return;
      if(form.elements.text.value.trim()||el('File').files.length)return toast('请先保存或清空当前草稿和附件');
      form.elements.text.value=msg.question;
      ask.checked=false;showScope();form.elements.text.focus();
      el('Failed').textContent=(msg.attachment?'请重新选择附件「'+msg.attachment+'」。':'')+'请核对问题与共享范围，勾选模型分析后发送。不会重复执行操作。';
    }
    if(prompt){form.elements.text.value=prompt;form.elements.text.focus();}
  });
  const busy=()=>!live()||!data||acting||switching||submit.disabled;
  async function switchTo(id,seq){
    if(busy()){el('Topics').value=topic;return;}
    switching=true;generation++;
    const input=form.elements.text;
    el('Attach').disabled=el('Topics').disabled=true;
    try{
      const v=await request('oncall/view',{thread:id});
      if(!current())return;
      if(id!==topic){
        drafts.set(topic,input.value);
        input.value=drafts.get(id)||'';
        el('File').value='';
        el('Failed').replaceChildren();
      }
      ask.checked=false;
      data=v;topic=id;draw();
      const list=el('Thread'),turn=seq&&list.querySelector('[data-turn="'+seq+'"]');
      if(turn){turn.scrollIntoView({block:'center'});turn.classList.add('dutyHit');}
      else list.scrollTop=list.scrollHeight;
    }catch(e){el('Topics').value=topic;toast(e.message);}
    finally{switching=false;el('Attach').disabled=el('Topics').disabled=false;}
  }
  function topicEditor(create){
    if(busy())return;
    const r=create?{}:data.current;
    edit(create?'新建值班会话':'会话设置',`<div class="dutyEditor">
      <label>会话名称<input name="title" maxlength="48" required value="${esc(r.title||'')}"></label>
      ${check('pinned','pin','置顶会话',r.pinned)}
      <label>助手人格<select name="persona">${Object.entries(data.personas).map(([k,v])=>
        `<option value="${k}" ${k===r.persona?'selected':''}>${esc(v.name)}</option>`).join('')}</select></label>
      <p id="dutyStyle"></p>
      <label>自定义提示（选填）<textarea name="prompt" rows="4" maxlength="600" placeholder="例如，按设备分组，列出下一步操作">\n${esc(r.prompt||'')}</textarea></label>
      <p>请勿输入凭据。人格与提示随本会话的模型问题发送，不会授予权限。每个会话保留最近 50 轮，主动汇报发到总览。</p>
      ${r.id&&r.id!=='main'?'<button type="button" id="dutyDelete">删除此会话</button>':''}</div>`,
      create?'创建':'保存',async f=>{
        const result=await post('thread',{...(r.id?{id:r.id,revision:r.revision}:{}),title:f.get('title'),pinned:f.has('pinned'),persona:f.get('persona'),prompt:f.get('prompt')});
        await switchTo(result.id);return result.note;
      });
    const style=$('#fields [name=persona]');
    style.onchange=()=>{$('#dutyStyle').textContent=data.personas[style.value].prompt||'按值班事实提供简短建议。';};
    style.onchange();
    const del=$('#dutyDelete');
    if(del)del.onclick=()=>edit('删除会话 · '+r.title,'<p>将删除所有对话和未确认的提议，保留个人记忆和审计记录。此操作不可撤销。</p>','确认删除',async()=>{
      const result=await post('thread',{id:r.id,revision:r.revision,remove:true});
      await switchTo('main');drafts.delete(r.id);return result.note;
    });
  }
  el('Topics').onchange=e=>switchTo(e.target.value);
  el('New').onclick=()=>topicEditor(true);
  el('Edit').onclick=()=>topicEditor(false);
  el('Find').onclick=()=>{
    if(busy())return;
    edit('搜索值班历史','<label>会话名称、问题或回答<input name="term" maxlength="100"></label><div id="dutyMatches"></div>','查找',async f=>{
      const {threads}=await request('oncall/view',{thread:topic,q:f.get('term').trim()});
      if(!current()||!$('#dutyMatches'))return false;
      $('#dutyMatches').innerHTML=threads.map(t=>`<button type="button" data-topic="${esc(t.id)}" data-hit="${t.hit||0}">${esc(t.title)} · ${t.count} 轮${t.preview?'<small>'+esc(t.preview)+'</small>':''}</button>`).join('')||'<p>未找到匹配的会话</p>';
      return false;
    });
    $('#dutyMatches').onclick=e=>{
      const item=e.target.closest('[data-topic]');
      if(!item||busy())return;
      $('#editor').close();void switchTo(item.dataset.topic,+item.dataset.hit);
    };
  };
  el('Attach').onclick=()=>{if(!busy())el('File').click();};
  el('Attach').title='UTF-8 的 TXT、MD、CSV、JSON 限 12000 字，PNG 或 JPEG 图片限 1 MiB';
  el('Remove').onclick=()=>{el('File').value='';showScope();};
  el('File').onchange=()=>{
    const f=el('File').files[0];
    if(f&&(!f.size||f.size>1048576||!/[.](txt|md|csv|json|png|jpe?g)$/i.test(f.name))){
      el('File').value='';toast(el('Attach').title);
    }
    showScope();
  };
  async function progress(item){
    if(item!==run||!current())return;
    const stopping=item.stop;
    try{
      const v=await request('oncall/'+(item.stop?'stop':'progress'),{generation:item.id});
      if(!current()||item!==run)return;
      if(v.active&&v.preview&&!item.stop){
        const list=el('Thread'),end=list.scrollHeight-list.clientHeight-list.scrollTop<36;
        el('Pending').textContent=v.preview;
        if(end)list.scrollTop=list.scrollHeight;
      }
    }catch{
      if(current()&&item===run)el('Status').textContent='暂时无法读取生成进度，正在重试。';
    }
    if(item===run&&current()&&stopping===item.stop)item.timer=setTimeout(()=>progress(item),400);
  }
  el('Stop').onclick=()=>{
    if(!run||run.stop)return;
    run.stop=true;clearTimeout(run.timer);
    el('Stop').disabled=true;el('Stop').textContent='正在停止…';
    void progress(run);
  };
  form.onsubmit=async e=>{
    e.preventDefault();
    if(busy())return;
    const input=form.elements.text,text=input.value,file=el('File').files[0];
    if(file&&!ask.checked){ask.focus();return toast('分析附件请先勾选本次模型分析');}
    if(ask.checked&&!data.connected){modelEditor();return;}
    if(!text.trim()){input.focus();return;}
    const body={text,thread:topic,threadRevision:data.current.revision};
    if(ask.checked)Object.assign(body,{askModel:true,policyRevision:data.revision,revision:data.modelAccess.revision,
      generation:Array.from(crypto.getRandomValues(new Uint8Array(16)),v=>v.toString(16).padStart(2,'0')).join('')});
    generation++;ask.checked=false;ask.disabled=true;
    const failed=el('Failed');
    failed.replaceChildren();input.value='';
    conversation(data.messages,text,true);
    submit.disabled=el('Attach').disabled=el('Remove').disabled=true;submit.textContent='处理中…';
    if(body.generation){
      run={id:body.generation};const item=run;
      el('Stop').hidden=false;el('Stop').disabled=false;el('Stop').textContent='停止生成';
      item.timer=setTimeout(()=>progress(item),250);
    }
    try{
      if(file)body.file={name:file.name,data:await new Promise((resolve,reject)=>{
        const reader=new FileReader();
        reader.onload=()=>resolve(reader.result.split(',')[1]);reader.onerror=()=>reject(Error('无法读取附件'));
        reader.readAsDataURL(file);
      })};
      if(!current())return;
      const r=run?.stop?{stopped:true}:await post('chat',body);
      if(r.stopped){
        conversation(data.messages);failed.textContent='已停止生成，未保存部分回答。';
        if(!input.value)input.value=text;
        else failed.textContent+=' 原问题：'+text;
        return;
      }
      el('File').value='';
      data.messages.push({question:text,answer:r.answer,attachment:file?.name});
      conversation(data.messages);
      if(r.plan)review(r.plan);
    }catch(e){
      if(!current())return;
      conversation(data.messages);
      failed.textContent='未收到完整回复。'+e.message+' 请先核对记录再重试。';
      if(!input.value)input.value=text;
      else{
        const original=document.createElement('p');
        original.textContent=text;
        failed.append(original);
      }
    }
    finally{
      if(run)clearTimeout(run.timer);
      run=null;el('Stop').hidden=true;
      submit.disabled=ask.disabled=el('Attach').disabled=el('Remove').disabled=false;
      showScope();await load();
    }
  };
  panel.refreshDuty=()=>{
    if(!live())el('Status').textContent='已离线，操作已暂停。';
    else if(Date.now()>=next)void load();
  };
  void load();
}
