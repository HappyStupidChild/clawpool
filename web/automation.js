'use strict';
function renderAutomation(force=false){
  if(page!=='automation'||!canOpen(page))return;
  if($('#auHome')?.here?.())return $('#auHome').tick(force);
  const owner=pool.user.id,token=activeToken,host=$('#content');
  views.delete(host);
  host.innerHTML=`<div id="auHome">
    <div id="auAlert" role="status">正在读取自动化规则…</div>
    <div id="auBoard" hidden>
      <section class="auPanel auTop">
        <div class="auLine"><div><h2>我的自动化</h2><p>按时间、设备状态或工作结果，发送站内消息或启动指定版本的工作流。</p></div>
          <button id="auNew" class="primary">${icon('add')}新建规则</button></div>
        <div id="auMetrics"></div>
      </section>
      <div class="auLayout">
        <section class="auPanel">
          <div class="auLine"><h2>触发规则</h2><select aria-label="筛选状态" id="auFilter">
            ${Object.entries({'':'全部状态',enabled:'已启用',paused:'已暂停',review:'需核对',finished:'已结束'}).map(([k,v])=>option(k,v)).join('')}</select></div>
          <div id="auRules"></div>
        </section>
        <div class="auCol">
          <section class="auPanel"><div class="auLine"><h2>最近触发</h2><button id="auHistory" class="simple">全部记录 ${icon('next')}</button></div><div id="auRecent"></div></section>
          <section class="auPanel"><div class="auLine"><h2>定时派单</h2><button id="auPlans" class="simple">管理计划 ${icon('next')}</button></div>
            <p>定时给单个智能体或岗位派单。</p><div id="auPlanList"></div></section>
          <a href="#studio" class="auLink">${icon('flow')}打开工作流画布 ${icon('next')}</a>
        </div>
      </div>
    </div>
    <dialog id="auDialog" aria-labelledby="auTitle">
      <div class="auLine"><h2 id="auTitle"></h2><button id="auClose" aria-label="关闭">${icon('x')}</button></div>
      <div id="auBody"></div><p id="auError" role="alert"></p>
    </dialog>
  </div>`;
  const root=$('#auHome'),dialog=$('#auDialog'),body=$('#auBody');
  const here=root.here=()=>root.isConnected&&page==='automation'&&pool?.user.id===owner&&canOpen(page)&&
    token===activeToken&&token===sessionStorage.getItem(tokenKey);
  const status={active:'运行中',enabled:'已启用',review:'需核对',paused:'已暂停',finished:'已结束'};
  const outcomes={started:'已启动',skipped:'已跳过',error:'需核对',message:'站内消息'};
  const runState={active:'执行中',done:'已完成',failed:'失败',stopped:'已停止'};
  const wd=['一','二','三','四','五','六','日'];
  const units={cpu:'%',memory:'%',queue:' 项',offline:''};
  const stepNames={agent:'智能体',model:'模型',browser:'浏览器',timer:'计时',file:'文件',knowledge:'知识',subflow:'子流程',loop:'循环',approval:'审批',notify:'通知',parallel:'并行',condition:'条件',join:'汇合',http:'业务接口'};
  let data,last=0,loading=false,busy=false,dirty=false,cursor=0,seq=0,historyId='',historyItems=[];
  const isMetric=k=>Object.hasOwn(units,k);
  const stamp=ms=>new Date(ms).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
  const buttonFor=(op,name,id='',cls='')=>`<button type="button" data-au="${op}" data-ref="${esc(id)}" class="${cls}">${name}</button>`;
  const placeholder=s=>`<p class="auEmpty">${esc(s)}</p>`;
  const label=v=>v.name+' · v'+v.version+' · '+v.flow.slice(0,6);
  const findVersion=id=>data.flows.find(x=>x.id===id);
  function condition(c){
    const k=c.kind;
    if(k==='clock'){
      const {days,time,zone}=c.calendar;
      return (days.length===7?'每天':'周'+days.map(n=>wd[n-1]).join('、'))+' '+time+' · '+zone;
    }
    if(isMetric(k))return (c.source?c.source+' · ':'')+data.kinds[k]+(k==='offline'?'':' ≥ '+c.threshold+units[k])+
      (c.hold?' · 持续 '+c.hold+' 分钟':'');
    if(k.startsWith('job.')&&c.source)return data.kinds[k]+' · '+c.source.replace('agent:','智能体 ').replace('role:','岗位 ');
    return data.kinds[k]+(c.source?' · '+(data.flows.find(v=>v.flow===c.source)?.name||c.source):'');
  }
  function action(c){
    const flow=findVersion(c.version);
    return c.version?(flow?label(flow):'已绑定版本 · '+c.version.slice(0,8)):'站内消息';
  }
  function card(r){
    const c=r.config,k=c.kind,active=r.status==='enabled',s=r.sample;
    const state=k==='clock'&&active?'下次 '+stamp(r.nextAt):active&&isMetric(k)&&s.at?
      '最近采样 '+(s.value===null?'暂无数据':s.value+units[k])+(s.latched?' · 等待恢复':s.hit?' · 观察中':''):
      r.pending?'待处理 '+r.pending+' 条':r.lastAt?'上次 '+stamp(r.lastAt):'尚未执行';
    return `<article class="auRule" data-rule="${esc(r.id)}">
      <div class="auLine"><div class="auName"><span class="auIcon">${icon(k==='clock'?'clock':isMetric(k)?'usage':'flow')}</span><h3>${esc(r.name)}</h3></div>
        <span class="auPill ${r.status}">${status[r.status]}</span></div>
      <div class="auPath"><div><small>当</small>${esc(condition(c))}</div><div><small>则</small>${esc(action(c))}</div></div>
      <p>${esc(state)} · 已执行 ${r.used} / ${c.limit}${c.cooldown?' · 冷却 '+c.cooldown+' 分钟':''}</p>
      ${r.note?`<p class="auNote">${esc(r.note)}</p>`:''}
      <div class="auButtons">
        ${buttonFor('edit',active?'查看设置':'编辑与启用',r.id)}
        ${buttonFor('history','触发记录'+(r.unread?' · '+r.unread:''),r.id)}
        ${buttonFor('copy','复制',r.id)}
        ${active?buttonFor('pause','暂停',r.id):buttonFor('archive','归档',r.id)}
      </div>
    </article>`;
  }
  function logEntry(h,full=false){
    return `<div class="auLog"><div class="auLine"><strong>${esc(h.name)}</strong><span class="auPill ${h.outcome}">${outcomes[h.outcome]}</span></div>
      <small>${stamp(h.at)} · ${esc(data.kinds[h.kind])}${full?' · 规则 v'+h.revision:''}</small>
      <p class="auReason">${esc(full?h.reason:h.reason.slice(0,110)+(h.reason.length>110?'…':''))}</p>
      ${full?`<small>触发于 ${esc(date(h.occurred))} · ${esc(h.subject||'调度端')} · ${esc(h.value)}</small>`:''}
      <div class="auButtons">
        ${h.run?`<a href="#studio/${esc(h.run)}">查看流程 · ${runState[h.runStatus]||'记录'}</a>`:''}
        ${full&&h.kind.startsWith('job.')?`<button data-action="job" data-id="${esc(h.subject)}" class="simple">来源任务</button>`:''}
        ${full&&h.kind.startsWith('flow.')?`<a href="#studio/${esc(h.subject)}">来源流程</a>`:''}
        ${!h.seen?buttonFor(full?'seen':'history',full?'标为已读':'查看消息',full?h.seq:h.rule,'simple'):''}
      </div></div>`;
  }
  function put(el,html){if(html!==el.cache){el.innerHTML=html;el.cache=html;}}
  function paint(){
    const {rules,plans}=data;
    const count=s=>rules.filter(x=>x.status===s).length;
    put($('#auMetrics'),[['规则总数',rules.length],['已启用',count('enabled')],['需核对',count('review')],
      ['未读提醒',rules.reduce((n,x)=>n+x.unread,0)]].map(([k,v])=>`<div><small>${k}</small><strong>${v}</strong></div>`).join(''));
    const filter=$('#auFilter').value;
    put($('#auRules'),rules.filter(r=>!filter||r.status===filter).map(card).join('')||placeholder(filter?'没有符合条件的规则。':'从「新建规则」选择场景，预览后手动启用。'));
    put($('#auRecent'),data.recent.slice(0,4).map(h=>logEntry(h)).join('')||placeholder('触发后可查看消息、启动结果和跳过原因。'));
    put($('#auPlanList'),plans.slice(0,4).map(x=>`<button data-action="schedule" data-id="${esc(x.id)}">${esc(x.name)} · ${x.status==='active'?stamp(x.nextAt):status[x.status]}</button>`).join(''));
    $('#auBoard').hidden=false;
  }
  function fail(e){
    const el=dialog.open?$('#auError'):$('#auAlert');
    el.textContent=e.status?e.message:'请求未确认，请先刷新并核对记录。';
    if(dialog.open)el.scrollIntoView({block:'nearest'});
  }
  let linked=true;
  async function load(full=false){
    if(!here()||busy||dialog.open||!operationOnline()||loading)return;
    loading=true;
    const n=++seq;
    try{
      const [next,recent]=await Promise.all([request('automation/list',{refresh:!full&&!!data}),request('automation/history',{})]);
      if(!here()||seq!==n||dialog.open)return;
      data={...data,...next,recent:recent.items};
      last=Date.now();
      $('#auAlert').textContent='';
      paint();
      if(linked){
        linked=false;
        const [,rule,record]=location.hash.split('/');
        if(itemId.test(rule||'')&&Number.isSafeInteger(+record)&&+record>0)history(rule,false,+record+1);
      }
    }catch(e){if(here()&&seq===n)fail(e);}
    finally{if(seq===n)loading=false;}
  }
  root.tick=force=>{if(force||Date.now()-last>10000)load(force);};
  function show(name,html){
    seq++;
    loading=false;
    $('#auTitle').textContent=name;
    $('#auError').textContent='';
    body.innerHTML=html;
    if(!dialog.open)dialog.showModal();
    dialog.scrollTop=0;
  }
  function close(){
    if(busy||dirty&&!confirm('放弃尚未保存的设置？'))return;
    dirty=false;
    dialog.close();
    load(true);
  }
  $('#auClose').onclick=close;
  dialog.oncancel=e=>{e.preventDefault();close();};
  $('#auPlans').onclick=()=>openSchedules();
  $('#auFilter').onchange=paint;
  async function call(op,d,done){
    if(!here()||busy)return;
    if(!operationOnline())return toast('请恢复连接后再操作');
    busy=true;
    const target=dialog.open?dialog:$('#auBoard'),n=++seq;
    loading=false;
    target.inert=true;
    $('#auError').textContent='';
    try{
      const result=await request('automation/'+op,d,['preview','history'].includes(op)?undefined:crypto.randomUUID());
      if(!here()||n!==seq)return;
      done(result);
    }catch(e){if(here()&&n===seq)fail(e);}
    finally{target.inert=false;busy=false;if(here()&&!dialog.open&&last===0)load(true);}
  }
  function saved(){
    dirty=false;
    dialog.close();
    last=0;
    toast('规则已更新');
  }
  function history(id,more=false,before=0){
    call('history',{id,before:more?cursor:before},res=>{
      historyId=id;
      historyItems=more?[...historyItems,...res.items]:res.items;
      cursor=historyItems.at(-1)?.seq||0;
      const pos=dialog.scrollTop;
      show('触发记录',`<p>最近记录按规则各保留 200 条。点击流程可核对后续执行情况。</p><div id="auLogList">${historyItems.map(x=>logEntry(x,true)).join('')||placeholder('暂无记录。')}</div>
        ${res.more?buttonFor('more','加载更早记录'):''}`);
      if(more)dialog.scrollTop=pos;
    });
  }
  const initial={name:'',kind:'clock',source:'',threshold:0,hold:0,calendar:null,cooldown:0,limit:30,version:'',
    body:'{{event}} · {{subject}} · {{value}}\n触发时间 {{time}}'};
  function editor(row,copy=false,config){
    const c=config||row?.config||initial,locked=!copy&&row?.status==='enabled';
    const id=copy?'':row?.id||'',revision=id?row.revision:0;
    const cal=c.calendar||{zone:Intl.DateTimeFormat().resolvedOptions().timeZone||'Asia/Shanghai',time:'09:00',days:[1,2,3,4,5]};
    const zones=[...new Set([cal.zone,'Asia/Shanghai','Asia/Tokyo','America/New_York','Europe/London','UTC',...(Intl.supportedValuesOf?.('timeZone')||[])])];
    const title=locked?'规则设置':id?'编辑规则':'新建规则';
    const flowOpts=data.flows.map(v=>option(v.id,label(v))).join('');
    const allFlows=[...new Map(data.flows.map(v=>[v.flow,v.flow])).keys()].map(key=>option(key,
      data.flows.find(v=>v.flow===key).name+' · '+key.slice(0,6))).join('');
    const name=copy&&!config?(c.name.slice(0,64)+' 副本'):c.name;
    show(title,`<form id="auForm">
      ${locked?`<p>暂停后可修改。暂停会停止后续触发，已启动的流程请到画布处理。</p>`:''}
      <fieldset ${locked?'disabled':''}>
        <label>规则名称<input name="name" required maxlength="72" autocomplete="off" placeholder="如 门店日报汇总" value="${esc(name)}"></label>
        <div class="auBlock">
          <h3>1 · 触发条件</h3>
          <label>触发类型<select name="kind">${Object.entries(data.kinds).map(([k,v])=>option(k,v)).join('')}</select></label>
          <div class="auPair" id="auCalendar">
            <label>当地时间<input type="time" name="time" value="${esc(cal.time)}"></label>
            <label>时区<select name="zone">${zones.map(z=>option(z,z)).join('')}</select></label>
            <div class="auDays">${wd.map((day,i)=>`<label><input type="checkbox" name="day" value="${i+1}" ${cal.days.includes(i+1)?'checked':''}>${day}</label>`).join('')}</div>
          </div>
          <label id="auNode">设备<select name="node">${option('','请选择已登记的设备')+data.nodes.map(x=>option(x.id,(x.name===x.id?'':x.name+' · ')+x.id+(x.online?'':' · 离线'))).join('')}</select></label>
          <label id="auJob">派单目标<select name="agent">${option('','所有目标')+
            ['agents','roles'].map((group,i)=>{
              const prefix=i?'role:':'agent:',ids=new Set(data.nodes.flatMap(n=>n[group]));
              if(c.source.startsWith(prefix))ids.add(c.source.slice(prefix.length));
              return [...ids].sort().map(x=>option(prefix+x,(i?'岗位 · ':'智能体 · ')+x)).join('');
            }).join('')}</select></label>
          <label id="auFlow">来源画布（所有版本）<select name="flow">${option('','请选择来源画布')+allFlows}</select></label>
          <div class="auPair" id="auMetric">
            <label id="auThreshold"><span>达到阈值</span><input name="threshold" type="number" min="1" max="100" value="${c.threshold||80}"></label>
            <label>持续分钟数<input name="hold" type="number" min="0" max="1440" value="${c.hold}"></label>
          </div>
          <p id="auHint"></p>
        </div>
        <div class="auBlock">
          <h3>2 · 执行动作</h3>
          <label>收到事件后<select name="version">${option('','发送给自己 · 站内消息')+flowOpts}</select></label>
          <p id="auAction"></p>
          <label><span id="auTextLabel">消息正文</span><textarea name="body" rows="3" maxlength="4000" required>\n${esc(c.body)}</textarea></label>
          <div class="auButtons">${Object.entries({event:'事件',subject:'来源',value:'数值或状态',time:'时间 UTC'}).map(([k,v])=>buttonFor('variable','＋ '+v,k)).join('')}</div>
        </div>
        <div class="auBlock">
          <h3>3 · 执行限制</h3>
          <div class="auPair">
            <label>冷却分钟数<input name="cooldown" type="number" required min="0" max="10080" value="${c.cooldown}"></label>
            <label>总次数上限<input name="limit" type="number" required min="1" max="10000" value="${c.limit}"></label>
          </div>
          <p>已执行 ${id?row.used:0} 次。冷却期间或上次流程仍待处理时跳过本次触发。修改规则不会清零。</p>
        </div>
      </fieldset>
      ${locked?buttonFor('pause','暂停规则',id):`<button type="submit" class="primary">预览与核对</button>`}
    </form>`);
    const f=$('#auForm'),a=f.elements;
    a.kind.value=c.kind;a.zone.value=cal.zone;a.version.value=c.version;
    if(c.kind.startsWith('job.'))a.agent.value=c.source;
    else if(c.kind.startsWith('flow.'))a.flow.value=c.source;
    else a.node.value=c.source;
    function syncForm(){
      const k=a.kind.value,metric=isMetric(k),job=k.startsWith('job.'),flow=k.startsWith('flow.');
      const toggle=(id,on)=>{
        const block=$('#au'+id);
        block.hidden=!on;
        for(const el of block.querySelectorAll('input,select'))el.disabled=!on;
      };
      toggle('Calendar',k==='clock');toggle('Node',metric&&k!=='queue');toggle('Job',job);toggle('Flow',flow);
      toggle('Metric',metric);toggle('Threshold',metric&&k!=='offline');
      $('#auThreshold span').textContent='达到阈值'+(k==='queue'?'（项）':'（%）');
      a.threshold.max=k==='queue'?1000000:100;
      a.node.required=a.flow.required=a.time.required=a.threshold.required=a.hold.required=true;
      $('#auHint').textContent=metric?'约每 10 秒采样一次。达到时长触发一次，恢复后才会再次触发。持续 0 分钟表示首次命中即触发。':
        job?'匹配本人手动任务与定时派单。只传任务编号和状态，不传原文或结果。':
        flow?'匹配本人画布主流程的状态变化。联动最多经过 6 条规则。':'按所选时区每周重复。错过 10 分钟的触发将跳过。';
      $('#auAction').textContent=a.version.value?'使用画布已保存的固定版本。流程可能调度设备、消耗模型额度或写入外部系统。':
        '在自动化中心查看消息。要启动工作流，请先在画布中保存版本。';
      $('#auTextLabel').textContent=a.version.value?'传给流程的输入':'消息正文';
    }
    syncForm();
    f.oninput=()=>{dirty=true;};
    a.kind.onchange=a.version.onchange=syncForm;
    f.onsubmit=e=>{
      e.preventDefault();
      if(locked)return;
      if(a.version.selectedIndex<0)return toast('请重新选择动作');
      const k=a.kind.value;
      const spec={id,revision,config:{name:a.name.value.trim(),kind:k,version:a.version.value,body:a.body.value,
        source:k.startsWith('job.')?a.agent.value.trim():k.startsWith('flow.')?a.flow.value:!a.node.disabled?a.node.value:'',
        calendar:k==='clock'?{zone:a.zone.value,time:a.time.value,days:new FormData(f).getAll('day').map(Number)}:null,
        hold:a.hold.disabled?0:+a.hold.value,threshold:a.threshold.disabled?0:+a.threshold.value,limit:+a.limit.value,cooldown:+a.cooldown.value}};
      call('preview',spec,result=>{
        const {slots,reading,action:dest,sample,remaining,confirmation}=result;
        show('确认自动化规则',`<div id="auPreview"><h3>${esc(spec.config.name)}</h3>
          <p>${esc(condition(spec.config))}</p>
          ${slots.map(t=>`<small>预计触发 · ${esc(date(t))}（浏览器当地时间）</small>`).join('')}
          ${reading?`<p>当前采样 · ${esc(reading.value??'无数据')}${esc(units[k])} · ${reading.hit?'已达到条件':'尚未达到条件'}</p>`:''}
          <h3>${esc(action(spec.config))}</h3>
          ${dest?`<p>${dest.steps.map(s=>esc((s.depth?'子流程 · ':'')+s.name+'（'+stepNames[s.type]+'）')).join('、')}</p>
            <p class="auRisk">触发后将以你的权限自动执行，可能使用额度、向外部服务发送数据或变更文件。请核对所有步骤。</p>`:
            '<p>可在自动化中心查看站内消息。</p>'}
          <strong>示例内容</strong><pre>${esc(sample)}</pre>
          <p>剩余 ${remaining} 次，冷却 ${spec.config.cooldown} 分钟。启用时开始监听，暂停期间的事件不补发。</p>
          <div class="auButtons"><button id="auBack">返回修改</button><button id="auSave">仅保存</button><button class="primary" id="auEnable">确认启用</button></div></div>`);
        $('#auBack').onclick=()=>editor(row,copy,spec.config);
        const save=enable=>call('save',{...spec,enable,confirmation},saved);
        $('#auEnable').onclick=()=>save(true);
        $('#auSave').onclick=()=>save(false);
      });
    };
  }
  $('#auNew').onclick=()=>editor();
  $('#auHistory').onclick=()=>history('');
  root.addEventListener('click',e=>{
    const b=e.target.closest('button[data-au]');
    if(!b||busy||!here())return;
    const {au:op,ref:id}=b.dataset;
    if(op==='variable'){
      const field=$('#auForm').elements.body;
      field.setRangeText('{{'+id+'}}',field.selectionStart,field.selectionEnd,'end');
      field.focus();dirty=true;return;
    }
    if(op==='history')return history(id);
    if(op==='more')return history(historyId,true);
    if(op==='seen')return call('seen',{seq:+id},()=>{
      historyItems.find(x=>x.seq===+id).seen=1;
      b.remove();last=0;
    });
    const row=data.rules.find(x=>x.id===id);
    if(!row)return;
    if(op==='edit'||op==='copy')return editor(row,op==='copy');
    if(['pause','archive'].includes(op)&&confirm(op==='pause'?'暂停「'+row.name+'」并清除待处理事件？已经启动的工作流会继续。':'归档「'+row.name+'」？归档后不能恢复，已有记录保留。'))
      call(op,{id,revision:row.revision},saved);
  });
  load(true);
}
