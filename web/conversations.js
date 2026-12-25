'use strict';
function renderConversations(){
  if(page!=='chat'||!canOpen('chat'))return;
  const host=$('#content');
  const old=$('#chatCenter'),path=location.hash,groupsOnly=path==='#chat/groups';
  if(old?.refreshChat&&old.dataset.route===path)return old.refreshChat();
  const drafts=old?.carryDrafts?.()||new Map();
  const createLabel=groupsOnly?'新建群聊':'新建对话';
  views.delete(host);
  host.innerHTML=`<section id="chatCenter" class="panel">
    <aside><button type="button" class="primary" data-c="create">${icon('add')} ${createLabel}</button>
      <input type="search" id="ccSearch" placeholder="搜索标题、提问和答复" aria-label="搜索会话">
      <div class="ccTabs"><button data-c="rooms" aria-pressed="true">${groupsOnly?'我的群聊':'我的会话'}</button><button data-c="archive">已归档</button></div>
      <div id="ccList"></div><div class="ccTabs"><button data-c="favorites">收藏</button><button data-c="recent">最近</button><button data-c="all" aria-pressed="true">全部</button></div>
      <input type="search" id="ccAgent" placeholder="设备、智能体或岗位" aria-label="搜索智能体"><div id="ccRoster"></div>
    </aside>
    <div class="ccMain">
      <div class="ccLine"><button type="button" class="ccMobile" data-c="back">‹ 会话</button><div id="ccHeading"></div>
      <button id="ccTopics" data-c="topics" hidden>话题</button>
      <button id="ccSettings" data-c="edit" hidden>会话设置</button></div>
      <div id="ccError" role="alert"></div>
      <div id="ccSwitch" role="status" hidden></div>
      <div id="ccThread" role="log" aria-live="polite"></div>
      <form id="ccForm" hidden>
        <div id="ccPeers"></div><div id="ccFiles"></div>
        <textarea rows="3" required maxlength="6000" aria-label="发送消息" placeholder="输入消息，点击 @ 成员指定回复者。⌘ / Ctrl + Enter 发送"></textarea>
        <div class="ccLine"><button type="button" data-c="attach">附件</button>
          <select aria-label="本轮模型" id="ccModel"></select>
          <button class="primary" type="submit">发送</button></div>
        <small id="ccHint"></small>
      </form>
    </div></section>`;
  const root=$('#chatCenter'),owner=pool.user.id,token=activeToken;
  const current=()=>root.isConnected&&page==='chat'&&pool?.user.id===owner&&token===activeToken&&token===sessionStorage.getItem(tokenKey)&&canOpen('chat');
  const get=s=>root.querySelector(s);
  const form=get('#ccForm'),input=get('textarea'),thread=get('#ccThread'),submit=get('[type=submit]'),model=get('#ccModel');
  let data,room='',archive=false,mode='all',ticket=0,next=0,busy=false,loading=false,queryTimer,before,switching='';
  root.dataset.route=path;
  root.carryDrafts=()=>{
    if(!current())return;
    clearTimeout(queryTimer);
    if(room)drafts.set(room,draft);
    return drafts;
  };
  const freshDraft=()=>({text:'',files:[],targets:[],model:'',retry:null,saved:[],transfers:new Map()});
  let draft=freshDraft();
  function error(message){if(current())get('#ccError').textContent=message;}
  function btn(c,label,id='',cls=''){
    return `<button type="button" data-c="${c}" data-id="${esc(id)}" class="${cls}">${esc(label)}</button>`;
  }
  const find=k=>data.roster.find(a=>a.key===k);
  const name=k=>find(k)?.label||k+' · 不可用';
  const when=x=>new Date(x).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
  function roster(){
    const term=get('#ccAgent').value.trim().toLowerCase();
    const list=mode==='recent'?data.recent.map(find).filter(Boolean):data.roster.filter(a=>mode!=='favorites'||data.stars.includes(a.key));
    update(get('#ccRoster'),list.filter(a=>[a.label,a.key,a.name,a.model].join(' ').toLowerCase().includes(term)).map(a=>
      `<div class="ccPerson"><button type="button" data-c="new" data-id="${esc(a.key)}">
      <i class="${a.ready?'ccReady':''}"></i><span>${esc(a.label)}<small>${esc(a.model||a.name||(a.ready?'可接单':'等待资源'))}</small></span></button>
      <button data-c="star" aria-label="${data.stars.includes(a.key)?'取消收藏':'收藏'} ${esc(a.label)}" data-id="${esc(a.key)}">${data.stars.includes(a.key)?'★':'☆'}</button></div>`).join('')||'<p>暂无匹配的智能体</p>');
  }
  function drawComposer(){
    const r=data.room;
    form.hidden=!!switching||!r||!!r.archived||!!before;
    if(form.hidden)return;
    const targets=draft.targets.length?draft.targets:r.members;
    update(get('#ccPeers'),r.members.map(k=>`<button type="button" data-c="mention" data-id="${esc(k)}" aria-pressed="${targets.includes(k)}">@${esc(name(k))}</button>`).join('')+
      (r.members.length>1?btn('everyone','全员'):''));
    update(get('#ccFiles'),draft.files.map(a=>btn('detach',a.name+' ×',a.id)).join(''));
    const choices=(find(targets[0])?.models||[]).filter(m=>targets.every(k=>find(k)?.models.includes(m)));
    const groups=Object.entries(find(targets[0])?.groups||{}).filter(([id])=>targets.every(k=>find(k)?.groups?.[id]));
    const options=[...groups.map(([id,label])=>['#'+id,'路由 · '+label]),...choices.map(m=>[m,m])];
    const stale=draft.model&&!options.some(([id])=>id===draft.model);
    if(stale)options.unshift([draft.model,'已不可用，请重选']);
    update(model,'<option value="">各自默认模型</option>'+options.map(([id,label])=>`<option value="${esc(id)}">${esc(label)}</option>`).join(''));
    model.value=draft.model;
    const waiting=r.turns.some(t=>t.current&&t.answers.some(x=>['queued','running','review'].includes(x.status)));
    const missing=targets.some(k=>!r.members.includes(k)||!find(k))||draft.verify;
    submit.disabled=!!(busy||waiting||missing||stale);
    get('#ccHint').textContent=missing?'成员或话题已变化，请重新点选回复者。':stale?'模型或路由不可用，请重新选择。':waiting?'等待本轮完成。如有待核查结果，请先核查。':
      '发送给 '+targets.length+' 位成员。'+(targets.every(k=>find(k)?.native)?'续接各自的 OpenClaw 会话。':'通过近期消息节选续聊。')+
      (r.members.length>1?'群内已完成的答复将用于后续交接。':'')+(choices.length?'':'临时选模型需新版 Worker 和模型授权。');
  }
  function renderAnswers(t){
    return `<section class="ccTurn">${t.current?'':'<small class="ccOld">其他话题 · '+esc(t.topic||'历史记录')+'</small>'}<div class="ccAsk">${esc(t.body)}${t.files.length?'<small>附件 '+t.files.length+' 份</small>':''}</div>`+
      t.answers.map(a=>`<article><div class="ccFrom"><b>${esc(a.label)}</b> · ${esc(states[a.status]||a.status)} · ${when(a.updatedAt)}</div>
      <div class="ccAnswer">${esc(a.output||({queued:'等待执行机领取…',running:'智能体正在处理…'}[a.status]||'暂无文本答复'))}</div>
      <details><summary>执行过程</summary><p>${when(a.createdAt)} 提交 · 已执行 ${a.attempts} 次 · ${a.native?'原生会话':'任务交接'} · ${esc(a.model||'默认模型')}</p>
      <p>工具调用 · ${a.tools.length?esc(a.tools.join(' → ')):'执行端未报告'}</p><p>任务号 ${esc(a.job)}</p></details>
      ${a.status==='succeeded'?btn('convert','转为任务'+(canOperate()?'或工作流':''),a.job):''}</article>`).join('')+'</section>';
  }
  function draw(switched=false){
    const r=data.room;
    update(get('#ccList'),data.rooms.filter(x=>!groupsOnly||x.size>=2).map(x=>`<button data-c="room" class="ccRow" data-id="${x.id}" aria-pressed="${x.id===room}"><strong>${x.pinned?'置顶 · ':''}${esc(x.title)}</strong>
      <small>${x.size>1?x.size+' 人群聊':'单聊'} · ${x.working?x.working+' 项处理中':when(x.updated)}</small></button>`).join('')||(groupsOnly?'<p>暂无匹配的群聊</p>':'<p>暂无会话</p>'));
    roster();
    get('#ccTopics').hidden=get('#ccSettings').hidden=!r;
    update(get('#ccHeading'),`<h2>${esc(r?.title||'与智能体协作')}</h2><p>${r?(r.archived?'已归档 · 可在设置中恢复':r.members.length+' 位 · '+esc(r.topic.title)):'选择智能体开始单聊，或新建跨设备群聊。'}</p>`);
    const end=thread.scrollHeight-thread.scrollTop-thread.clientHeight<64;
    const saved=before||r?.archived?'':draft.saved.map((s,i)=>`<section class="ccSaved">
      <strong>${s.retry?'上次发送未确认，请先核对记录':'暂存草稿'}</strong>
      <p>${esc(s.text)}</p>${s.files.length?'<small>附件 '+s.files.length+' 份</small>':''}
      ${btn('restore','取回到输入框',i)}<small>当前草稿将保留，不会自动发送。</small></section>`).join('');
    const html=r?(r.before?btn('older','更早消息'):'')+r.turns.map(renderAnswers).join('')+(before?btn('latest','回到最新消息'):'')+saved:'';
    update(thread,html||`<div class="ccEmpty">${icon('agentsIcon')}<h2>${r?'开始协作':'从一个问题开始'}</h2><p>${r?'每条消息按实际派单执行，会产生正常的模型费用。':'可选择多台设备上的智能体，指定回复者，共享近期对话和附件。'}</p>${r?'':btn('create',createLabel,'','primary')}</div>`);
    if(switched||end)thread.scrollTop=before?0:thread.scrollHeight;
    if(switched)input.value=draft.text;
    drawComposer();
  }
  // A room selection takes precedence over polling and debounced searches.
  // Never enable the previous recipients while waiting for the selected room.
  async function load(id=switching||room,cursor=switching?0:before){
    if(!current()||busy)return;
    const seq=++ticket;loading=true;
    const opening=!!id&&(id!==room||!!switching);
    const indicator=get('#ccSwitch');
    if(opening){
      clearTimeout(queryTimer);
      switching=id;
      const label=data?.rooms.find(r=>r.id===id)?.title;
      form.hidden=submit.disabled=thread.hidden=get('#ccHeading').hidden=get('#ccTopics').hidden=get('#ccSettings').hidden=true;
      error('');
      indicator.hidden=false;
      indicator.textContent=label?'正在打开「'+label+'」…':'正在打开会话…';
    }
    try{
      const value=await request('chat/view',{room:id,q:get('#ccSearch').value,archive,before:cursor||undefined});
      if(!current()||seq!==ticket)return;
      if(id&&value.room?.id!==id)throw Error('会话不匹配');
      switching='';
      indicator.hidden=true;
      thread.hidden=get('#ccHeading').hidden=false;
      const changed=room!==id||before!==cursor;
      if(room!==id){
        if(room)drafts.set(room,draft);
        draft=drafts.get(id)||freshDraft();
      }
      data=value;room=id;before=cursor;
      if(data.room){
        const members=JSON.stringify([data.room.members,data.room.topic.id]);
        if(draft.members&&draft.members!==members&&(draft.text||draft.files.length||draft.targets.length))draft.verify=true;
        draft.members=members;
      }
      draw(changed);
      error(draft.retry?'发送结果未确认，请核对记录后再试。':'');
    }catch(e){
      if(!current()||seq!==ticket)return;
      if(opening){
        indicator.innerHTML='未能打开会话。'+(e.status?esc(e.message):'请检查网络后重试。')+btn('retryRoom','重试')+btn('roomList','返回会话列表');
      }else error(e.status?e.message:'暂时无法刷新会话，请检查网络。');
    }
    finally{if(seq===ticket){loading=false;next=Date.now()+3000;}}
  }
  async function mutate(verb,body,key=crypto.randomUUID()){
    if(!current()||busy||switching||!operationOnline())throw Error('请检查网络或等待当前操作完成');
    busy=true;ticket++;loading=false;
    try{return await request('chat/'+verb,body,key);}
    finally{busy=false;}
  }
  function memberBoxes(chosen){
    return `<div class="ccChoices">${data.roster.map(a=>`<label><input type="checkbox" name="member" value="${esc(a.key)}" ${chosen.includes(a.key)?'checked':''}><span>${esc(a.label)}<small>${esc(a.model||a.name||'自动调度')}</small></span></label>`).join('')||'<p>暂无可用成员，请核对执行机及账号授权。</p>'}</div>`;
  }
  function configure(r,first){
    const selected=r?.members||[first].filter(Boolean);
    const revision=r?.revision;
    edit(r?'会话设置':createLabel,`<label>会话名称<input name="roomTitle" maxlength="64" required value="${esc(r?.title||(first?name(first).slice(0,64):''))}" placeholder="例如 市场调研组"></label>
      ${r?`<div class="ccChoices"><label><input name="pinned" type="checkbox" ${r.pinned?'checked':''}>置顶</label><label><input name="archived" type="checkbox" ${r.archived?'checked':''}>归档</label>
      <label><input name="reset" type="checkbox">开始新话题，停止续接原生会话</label></div><p>变更成员或开始新话题会保留记录，后续消息不会自动交接旧内容。</p>`:''}
      <h3>成员 · ${groupsOnly?'选择 2 至 12 位':'最多 12 位'}</h3>${memberBoxes(selected)}`,'保存',async f=>{
      const members=f.getAll('member'),title=f.get('roomTitle');
      if(groupsOnly&&members.length<2)throw Error('群聊至少需要两位成员。如需转为单聊，请在统一对话中编辑。');
      const changed=members.length!==selected.length||members.some(k=>!selected.includes(k));
      const result=r?await mutate('edit',{room:r.id,revision,title,pinned:f.has('pinned'),archived:f.has('archived'),
        reset:f.has('reset'),...(changed?{members}:{})}):await mutate('create',{title,members});
      if(!current())return;
      if(r&&(changed||f.has('reset'))){draft.targets=[];draft.model='';}
      archive=f.has('archived');tabs();
      await load(result.room,0);
      root.classList.add('ccOpened');
    });
  }
  async function topics(r,page=1){
    const view=await request('chat/topics',{room:r.id,page});
    if(!current()||switching||room!==r.id||editor.open&&!$('#ccTopicList'))return;
    if(view.revision!==r.revision)throw Error('会话已更新，请重新打开');
    const controls=(x,i)=>r.archived?'':x.current?
      '<button type="button" data-topic="new">新话题</button><button type="button" data-topic="rename">重命名</button>':
      x.compatible?`<button type="button" data-topic="resume" data-index="${i}">续接此话题</button>`:'成员或设备已变化';
    info('话题与 OpenClaw 原生会话',`<div id="ccTopicList">
      <p>每个话题独立保留各成员的会话。原生领取次数来自平台记录。设备清理或重置后可能无法找回原上下文。</p>
      ${view.items.map((x,i)=>`<section><b>${x.current?'当前 · ':''}${esc(x.title)}</b>
        <small>${when(x.updated)}</small>
        ${x.agents.map(a=>`<p>${esc(a.target)} · 完成 ${a.done} / ${a.requests} · 原生领取 ${a.nativeRuns}</p>`).join('')||'<p>尚无对话任务</p>'}
        <div>${controls(x,i)}</div></section>`).join('')}
      <div><button type="button" data-page="${page-1}" ${page===1?'disabled':''}>上一页</button>${page}<button type="button" data-page="${page+1}" ${view.more?'':'disabled'}>下一页</button></div></div>`);
    $('#ccTopicList').onclick=e=>{
      const {topic:action,index,page}=e.target.dataset;
      if(page)return void topics(r,Number(page)).catch(e=>error(e.message));
      if(!action)return;
      const x=view.items[index||0],resume=action==='resume',rename=action==='rename';
      edit(resume?'续接话题':rename?'重命名当前话题':'开始新话题',
        resume?`<p>续接「${esc(x.title)}」及其中各成员的原生会话。下次交接仅使用该话题的消息。</p>`:
        `<label>话题名称<input required maxlength="64" name="topicTitle" value="${rename?esc(x.title):''}"></label>${rename?'':'<p>从空白上下文开始，原话题可在此处续接。</p>'}`,
        resume?'确认续接':rename?'保存':'创建话题',async f=>{
          await mutate('topic',{action,room:r.id,revision:r.revision,...(resume?{topic:x.id}:{title:f.get('topicTitle')})});
          if(!current()||room!==r.id)return;
          if(!rename){draft.targets=[];draft.model='';draft.retry=null;}
          await load(room,0);
          thread.scrollTop=thread.scrollHeight;
        });
    };
  }
  function convert(job){
    const r=data.room,pending=draft.transfers;
    edit('交接此答复',`<label>交付方式<select name="kind"><option value="task">新任务 · 一位成员</option>${canOperate()?'<option value="flow">串行工作流 · 按下方顺序执行</option>':''}</select></label>
      <label>后续指令<textarea name="next" rows="3" maxlength="2000" required></textarea></label>
      <p>附带当前答复。工作流首位执行指令，后续人员复核并完善。</p>${memberBoxes([])}`,'确认派发',async f=>{
        if(!operationOnline())throw Error('请恢复连接后再确认交接。');
        const content={job,room:r.id,kind:f.get('kind'),prompt:f.get('next'),targets:f.getAll('member')};
        // The server can return the original receipt even after the room revision advances.
        const signature=JSON.stringify(content);
        const attempt=pending.get(signature)||{key:crypto.randomUUID(),revision:r.revision};
        pending.set(signature,attempt);
        let result;
        try{
          result=await mutate('convert',{...content,revision:attempt.revision},attempt.key);
        }catch(e){
          if(!e.status||e.status>=500)throw Error('交接结果未确认。请核对任务队列或工作流。原样重试不会重复派发，修改内容将另行派发。');
          pending.delete(signature);
          throw e;
        }
        pending.delete(signature);
        return result.flow?'已创建工作流 '+result.flow:'已提交任务 '+result.job;
      });
  }
  function attach(){
    const selected=new Map(draft.files.map(f=>[f.id,f])),roomId=room;
    edit('添加附件',`<label>上传至资料库<input type="file" name="upload"></label><p>最多 5 MiB，上传后按资料库权限共享。也可选择已有资料。</p>
      <label>查找资料<input id="ccFilter" type="search" maxlength="100"></label><div class="ccChoices" id="ccPick"></div>
      <div class="ccLine"><button type="button" id="ccPrev">上一页</button><span id="ccPage"></span><button type="button" id="ccNext">下一页</button></div>`,'加入消息',async f=>{
      const file=f.get('upload');
      if(file?.name){
        if(!file.size||file.size>5242880||selected.size>=6)throw Error('请检查文件大小和附件数量');
        const data=await new Promise((resolve,reject)=>{
          const reader=new FileReader();reader.onload=()=>resolve(reader.result.split(',')[1]);
          reader.onerror=()=>reject(Error('文件读取失败'));reader.readAsDataURL(file);
        });
        if(!current()||roomId!==room||!editor.open)return false;
        const result=await request('files',{name:file.name,data,type:file.type,kind:'file',department:pool.user.department||''});
        selected.set(result.id,{id:result.id,name:file.name});
      }
      if(selected.size>6)throw Error('最多 6 份附件');
      if(current()&&roomId===room){draft.files=[...selected.values()];drawComposer();}
    });
    const box=$('#ccPick'),filter=$('#ccFilter');
    let index=1,seq=0;
    async function list(n){
      const ticket=++seq;
      try{
        const response=await request('handoff/catalog',{kind:'documents',q:filter.value,page:n});
        if(!box.isConnected||ticket!==seq)return;
        index=response.page;
        $('#ccPrev').disabled=index===1;$('#ccNext').disabled=index===response.pages;
        $('#ccPage').textContent=index+' / '+response.pages;
        box.innerHTML=response.items.map(f=>`<label><input type="checkbox" value="${f.id}" ${selected.has(f.id)?'checked':''}>${esc(f.name)} · ${formatSize(f.size)}</label>`).join('')||'<p>暂无资料</p>';
        box.onchange=e=>{
          const id=e.target.value,doc=response.items.find(a=>a.id===id);
          if(e.target.checked)selected.set(id,{id,name:doc.name});else selected.delete(id);
        };
      }catch(e){if(box.isConnected)box.textContent=e.message;}
    }
    filter.oninput=()=>list(1);$('#ccPrev').onclick=()=>list(index-1);$('#ccNext').onclick=()=>list(index+1);void list(1);
  }
  function tabs(){
    for(const b of root.querySelectorAll('.ccTabs button'))b.setAttribute('aria-pressed',String([mode,archive?'archive':'rooms'].includes(b.dataset.c)));
  }
  root.onclick=async e=>{
    const b=e.target.closest('[data-c]');if(!b||!current())return;
    const {c,id}=b.dataset;
    if(busy){
      if(c==='room'||c==='back')toast('当前操作尚未完成，请稍后再切换会话。');
      return;
    }
    if(c==='back'||c==='roomList'){
      root.classList.remove('ccOpened');
      if(switching||c==='roomList'){
        // Back must also cancel a failed or in-flight selection. A late
        // response must not reopen the room or disable the list again.
        clearTimeout(queryTimer);
        ticket++;loading=false;switching='';
        get('#ccSwitch').hidden=true;
        thread.hidden=get('#ccHeading').hidden=false;
        if(room)drafts.set(room,draft);
        room='';before=0;draft=freshDraft();
        if(data){data={...data,room:null};draw(true);}
        error('');
      }
      if(!data||c==='roomList')await load('',0);
      return;
    }
    if(c==='retryRoom'&&switching)return load();
    if(!data||switching&&c!=='room')return;
    try{
      if(c==='create'||c==='new')configure(null,id);
      if(c==='edit')configure(data.room);
      if(c==='topics')await topics(data.room);
      if(c==='room'){root.classList.add('ccOpened');await load(id,0);}
      if(c==='older')await load(room,data.room.before);
      if(c==='latest')await load(room,0);
      if(c==='star'){await mutate('star',{target:id,star:!data.stars.includes(id)});await load();}
      if(['favorites','recent','all'].includes(c)){mode=c;tabs();roster();}
      if(['rooms','archive'].includes(c)){archive=c==='archive';tabs();await load();}
      if(c==='mention'){
        if(draft.verify){draft.targets=[];draft.verify=false;}
        draft.targets=draft.targets.includes(id)?draft.targets.filter(k=>k!==id):[...draft.targets,id];
        drawComposer();
      }
      if(c==='everyone'){draft.verify=false;draft.targets=[];drawComposer();}
      if(c==='attach')attach();
      if(c==='detach'){draft.files=draft.files.filter(f=>f.id!==id);drawComposer();}
      if(c==='restore'){
        const [saved]=draft.saved.splice(Number(id),1);
        if(!saved)return;
        const {text,files,targets,model,retry,members,verify}=draft;
        if(text||files.length)draft.saved.unshift({text,files,targets,model,retry,members,verify});
        Object.assign(draft,saved,{members,verify:saved.verify||members!==saved.members});
        draw(true);input.focus();
      }
      if(c==='convert')convert(id);
    }catch(e){error(e.message);}
  };
  get('#ccAgent').oninput=roster;
  get('#ccSearch').oninput=()=>{clearTimeout(queryTimer);queryTimer=setTimeout(()=>load(),240);};
  input.oninput=()=>{draft.text=input.value;};
  input.onkeydown=e=>{if((e.ctrlKey||e.metaKey)&&e.key==='Enter'&&!e.isComposing){e.preventDefault();form.requestSubmit();}};
  model.onchange=()=>{draft.model=model.value;drawComposer();};
  form.onsubmit=async e=>{
    e.preventDefault();
    if(!current()||switching||form.hidden||!data?.room||room!==data.room.id||busy||submit.disabled||!input.value.trim())return;
    if(!operationOnline())return error('请恢复连接后再发送，消息已留在输入框。');
    const r=data.room,text=input.value;
    const body={room,text,files:draft.files.map(f=>f.id),...(model.value.startsWith('#')?{strategy:model.value.slice(1)}:{model:model.value}),targets:draft.targets.length?draft.targets:r.members};
    const fingerprint=JSON.stringify(body);
    const retry=draft.retry?.fingerprint===fingerprint?draft.retry:{fingerprint,key:crypto.randomUUID(),revision:r.revision};
    const original={text,files:draft.files,targets:draft.targets,model:draft.model,members:draft.members,retry};
    draft.retry=null;draft.text=input.value='';draft.files=[];get('#ccFiles').replaceChildren();submit.disabled=true;
    const pending=document.createElement('div');pending.className='ccAsk';pending.textContent=text;thread.append(pending);
    thread.scrollTop=thread.scrollHeight;
    try{
      const receipt=await mutate('send',{...body,revision:retry.revision},retry.key);
      if(!current())return;
      if(receipt.duplicate){pending.remove();toast('已确认上条消息送达，未重复发送。');}
      await load();
    }catch(e){
      if(e.status&&e.status<500)original.retry=null;
      if(!current()||input.value)draft.saved.unshift(original);
      else Object.assign(draft,original);
      if(!current())return;
      pending.remove();draw(true);
      error(original.retry?'发送结果未确认，请核对记录后再试。':e.message);
    }
  };
  root.refreshChat=()=>{if(current()&&!switching&&!loading&&!busy&&!before&&!document.hidden&&Date.now()>=next)void load();};
  const desired=location.hash.split('/')[1];
  const initial=!groupsOnly&&/^[a-zA-Z0-9_-]{1,64}$/.test(desired)?desired:'';
  if(initial)root.classList.add('ccOpened');
  void load(initial);
}
