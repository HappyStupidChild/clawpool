'use strict';

function syncMessageBadge(){
  const n=pool?.messageBadge?.unread||0,el=$('#msgBadge');
  el.hidden=!n||!canOpen('messages');
  el.textContent=el.hidden?'':n>99?'99+':String(n);
  el.setAttribute('aria-label',n+' 条未读消息');
}

function renderMessages(force=false){
  if(page!=='messages'||!canOpen(page))return;
  if($('#msgHome')?.here?.())return $('#msgHome').tick(force);
  const owner=pool.user.id,token=activeToken,host=$('#content'),staff=canOperate();
  const types={marketplace:['企业应用','plug'],reminder:['个人提醒','clock'],follow:['任务关注','jobs'],schedule:['定时派单','clock'],
    ...(staff?{approval:['审批','check'],automation:['自动化','controls'],studio:['工作流画布','flow'],
      team:['团队协作','people'],operation:['运维操作','workerIcon'],outage:['设备状态','server']}:{}),
    ...(isAdmin()?{duty:['值班助手','bell']}:{})};
  const tabs={all:'收件箱',unread:'未读',action:'待处理',future:'稍后提醒'};
  const channels={reminder:'个人提醒到期',later:'暂缓的消息到期',automation:'自动化消息与异常',studio:'画布通知、审批与失败'};
  const statuses={accepted:'推送服务已接收',rejected:'推送服务已拒绝',unknown:'未确认送达',sending:'发送中',queued:'排队中'};
  views.delete(host);
  host.innerHTML=`<div id="msgHome">
    <div class="msgBar"><div><h2>我的消息</h2><p>集中查看工作进展、审批和个人提醒。已读的待办仍会保留。</p></div>
      <div class="msgFlex"><button id="msgSettings" disabled>${icon('controls')}通知设置</button>
        <button id="msgNew" class="primary">${icon('add')}新建提醒</button></div></div>
    <div id="msgAlert" role="status">正在读取消息…</div>
    <div id="msgBoard" hidden>
      <div id="msgTabs" aria-label="消息分类">${Object.entries(tabs).map(([k,v])=>`<button data-tab="${k}">${v}<strong></strong></button>`).join('')}</div>
      <div class="msgPanel">
        <form id="msgFilters" class="msgFlex" role="search">
          <select id="msgType" aria-label="消息来源">${option('','全部来源')}${Object.entries(types).map(([k,[v]])=>option(k,v)).join('')}</select>
          <input id="msgSearch" type="search" maxlength="80" aria-label="搜索消息" placeholder="搜索消息" autocomplete="off">
          <button type="submit">搜索</button><button type="button" id="msgRead">本页标为已读</button>
        </form>
        <div id="msgList"></div>
        <div class="msgBar"><small id="msgCount" aria-live="polite"></small><div class="msgFlex"><button id="msgPrev">上一页</button><button id="msgNext">下一页</button></div></div>
      </div>
      <div class="msgBar msgTip"><p id="msgChannel"></p><button class="simple" id="msgRefresh">刷新消息</button></div>
    </div>
    <dialog id="msgDialog" aria-labelledby="msgTitle">
      <div class="msgBar"><h2 id="msgTitle"></h2><button id="msgClose" aria-label="关闭">${icon('x')}</button></div>
      <form id="msgForm"><div id="msgBody"></div><p role="alert" id="msgError"></p><div class="msgFlex" id="msgFoot"></div></form>
    </dialog></div>`;
  const root=$('#msgHome'),dialog=$('#msgDialog'),form=$('#msgForm'),board=$('#msgBoard');
  const here=root.here=()=>root.isConnected&&page==='messages'&&pool?.user.id===owner&&canOpen(page)&&
    token===activeToken&&token===sessionStorage.getItem(tokenKey);
  const stamp=at=>new Date(at).toLocaleString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
  const ref=({item,revision})=>({item,revision});
  const filter={tab:'all',q:'',type:'',page:1};
  let data,channel,seq=0,last=0,reading=false,busy=false;
  const button=(op,text)=>`<button type="button" class="simple" data-msg="${op}">${text}</button>`;
  function destination(x){
    const r=x.route;
    if(!r)return '';
    if(r.kind==='job'||r.kind==='schedule')return `<button class="simple" data-action="${r.kind}" data-id="${esc(r.id)}">查看${r.kind==='job'?'任务':'计划'}</button>`;
    if(r.kind==='commands'&&r.batch)return button('operation','查看操作');
    const link=r.kind==='oncall'?'management/oncall':r.kind==='commands'?'commands':r.kind+'/'+encodeURIComponent(r.id)+(r.seq?'/'+r.seq:'');
    return `<a href="#${esc(link)}">${x.type==='approval'?'查看审批':r.kind==='automation'?'查看记录':'查看详情'}${icon('next')}</a>`;
  }
  function card(x,i){
    const [label,glyph]=types[x.type],personal=x.type==='reminder',fresh=!x.seen&&!x.future;
    return `<article data-pos="${i}" class="msgRow ${fresh?'msgFresh':''}" data-source="${x.type}">
      <span class="msgSymbol">${icon(glyph)}</span>
      <div class="msgCopy"><div class="msgFlex msgMeta">
        <small>${label}</small>${fresh?'<span class="msgDot">未读</span>':''}${x.action&&!x.future?'<span class="msgTodo">待处理</span>':''}
        <small>${x.future?'将于 ':x.later?'再次提醒 ':''}${stamp(x.at)}</small></div>
        <h3>${esc(x.title)}</h3><p>${esc(x.detail)}${x.later?' · 原时间 '+stamp(x.original):''}</p></div>
      <div class="msgFlex msgActions">${fresh?button('seen','标为已读'):''}${button('later',personal||x.future?'改时间':'稍后提醒')}
      ${x.later&&x.future?button('wake','移回收件箱'):''}${personal?button('finish',x.future?'取消提醒':'完成'):destination(x)}</div>
      </article>`;
  }
  function paint(){
    const s=data.summary;
    pool.messageBadge=s;
    syncMessageBadge();
    moduleNavigation.configure();
    filter.page=data.page;
    for(const b of root.querySelectorAll('[data-tab]')){
      b.setAttribute('aria-pressed',String(filter.tab===b.dataset.tab));
      b.querySelector('strong').textContent=s[b.dataset.tab==='all'?'total':b.dataset.tab];
    }
    const html=data.items.map(card).join('')||`<div class="msgEmpty">${icon('bell')}<h3>${filter.type||filter.q?'没有匹配的消息':({all:'暂时没有消息',unread:'消息都已读完',action:'暂无待处理事项',future:'还没有安排提醒'})[filter.tab]}</h3>
      <p>${filter.type||filter.q?button('clear','清空筛选'):'有新的进展时会自动更新。'}</p></div>`;
    const el=$('#msgList');
    if(el.prev!==html){el.innerHTML=html;el.prev=html;}
    $('#msgRead').disabled=!data.items.some(x=>!x.future&&!x.seen);
    $('#msgPrev').disabled=data.page<=1;
    $('#msgNext').disabled=data.page>=data.pages;
    $('#msgCount').textContent=`共 ${data.count} 条 · 第 ${data.page} / ${data.pages} 页`;
    $('#msgChannel').textContent='站内消息已开启 · '+(!channel.available?'未绑定手机推送':channel.choices.length?'已选择 '+channel.choices.length+' 类手机提醒':'未开启消息中心手机提醒');
    $('#msgSettings').disabled=false;
    board.hidden=false;
  }
  function fail(e){
    (dialog.open?$('#msgError'):$('#msgAlert')).textContent=e.status?e.message:'请求未确认，请刷新后核对结果。';
  }
  async function load(){
    if(!here()||busy||dialog.open||!operationOnline())return;
    const n=++seq;
    reading=true;
    try{
      const [result,settings]=await Promise.all([request('messages/list',filter),request('messages/channel',{})]);
      if(!here()||n!==seq||dialog.open)return;
      data=result;channel=settings;last=Date.now();
      paint();$('#msgAlert').textContent='';
    }catch(e){if(here()&&n===seq)fail(e);}
    finally{if(n===seq)reading=false;}
  }
  root.tick=force=>{if(force||!reading&&Date.now()-last>15000)load();};
  function reset(){
    filter.q='';filter.type='';filter.page=1;
    $('#msgFilters').reset();
  }
  async function change(op,d,key=crypto.randomUUID()){
    if(!here()||busy)return;
    if(!operationOnline())return toast('请恢复连接后再操作');
    ++seq;reading=false;busy=true;
    const target=dialog.open?dialog:root;
    target.inert=true;
    try{
      await request('messages/'+op,d,key);
      if(!here())return;
      if(op==='remind'){reset();filter.tab='future';}
      if(dialog.open)dialog.close();
      toast(({test:'测试已排队，请稍后查看投递状态',remind:'已安排提醒',settings:'已保存推送设置',seen:'已标记为已读',wake:'已移回收件箱',finish:'已结束提醒',later:'已更新提醒时间'})[op]);
    }catch(e){if(here())fail(e);return;}
    finally{busy=false;target.inert=false;}
    if(here()){last=0;load();refresh(false);}
  }
  function show(title,html,submit,run,extra=''){
    if(!here()||busy||dialog.open)return;
    ++seq;reading=false;
    $('#msgTitle').textContent=title;
    $('#msgError').textContent='';
    $('#msgBody').innerHTML=html;
    $('#msgFoot').innerHTML=extra+(submit?`<button type="submit" class="primary">${submit}</button>`:'');
    form.onsubmit=e=>{e.preventDefault();if(run&&!busy&&here())run();};
    dialog.showModal();
  }
  const local=at=>new Date(at-new Date(at).getTimezoneOffset()*60000).toISOString().slice(0,16);
  function reminder(x){
    const now=(data?.now||Date.now())+(last?Date.now()-last:0);
    const start=x?.future?x.at:now+3600000;
    let requestId,previous;
    show(x?'修改提醒时间':'新建个人提醒',
      (x?`<h3>${esc(x.title)}</h3>`:`<label>提醒内容<input id="msgText" maxlength="90" required placeholder="例如，核对本周交付清单" autocomplete="off"></label>`)+
      `<label>提醒时间 · ${esc(Intl.DateTimeFormat().resolvedOptions().timeZone)}<input type="datetime-local" id="msgAt" required value="${local(start)}"></label>
       <div class="msgFlex">${[10,60,1440].map((n,i)=>`<button type="button" data-min="${n}">${['10 分钟后','1 小时后','24 小时后'][i]}</button>`).join('')}</div>
       <p>${x?.route?'暂时移出收件箱。来源状态变化或到期时重新显示，不会改变审批或执行期限。':'仅自己可见，最长可提前 366 天安排。请勿填写密码或密钥。'}</p>`,
      '保存提醒',()=>{
        const at=new Date($('#msgAt').value).getTime();
        if(!Number.isFinite(at)||local(at)!==$('#msgAt').value){$('#msgError').textContent='请检查本地时间';return;}
        const d=x?{items:[ref(x)],at}:{title:$('#msgText').value,at};
        if(previous!==JSON.stringify(d)){previous=JSON.stringify(d);requestId=crypto.randomUUID();}
        change(x?'later':'remind',d,requestId);
      });
    for(const b of dialog.querySelectorAll('[data-min]'))b.onclick=()=>{$('#msgAt').value=local(now+60000*+b.dataset.min);};
  }
  function settings(){
    if(!channel)return load();
    const {available,revision,options,choices,last:sent,now,testAfter}=channel;
    const blocked=testAfter>now||['sending','queued'].includes(sent?.status);
    const links=`<p>其他推送单独管理</p><div class="msgFlex"><a href="#following">任务关注</a>${isAdmin()?'<a href="#commands">审批提醒</a>':''}${staff?'<a href="#connections">设备离线</a>':''}</div>`;
    show('通知设置',`<h3>站内收件箱 · 始终开启</h3><p>手机推送通过企业自建 ntfy 发送。仅发送通用提示，不包含标题、正文或设备信息。</p>`+
      (available?`<fieldset><legend>选择要推送的新消息</legend>${options.map(k=>`<label><input type="checkbox" value="${k}" ${choices.includes(k)?'checked':''}>${channels[k]}</label>`).join('')}</fieldset>
        <p>全部取消并保存即可关闭。测试仅发送一次，无需保存。${blocked?'下一次测试请稍后重新打开设置。':''}</p>
        <p>${sent?(sent.kind==='messageTest'?'测试':'消息')+' · '+stamp(sent.at)+' · '+statuses[sent.status]:'暂无投递记录'}</p>`:
        '<p>本账号未绑定推送。请管理员在调度端 ops/ntfy.json 配置个人接收渠道并重启服务。</p>')+links,
      available?'保存设置':'',()=>change('settings',{revision,choices:Array.from(form.querySelectorAll('input:checked'),el=>el.value)}),
      available?`<button type="button" id="msgTest" ${blocked?'disabled':''}>发送测试</button>`:'');
    if(available)$('#msgTest').onclick=()=>{if(confirm('向本账号已绑定的 ntfy 主题发送一条通用测试提示？'))change('test',{revision});};
  }
  $('#msgNew').onclick=()=>reminder();
  $('#msgSettings').onclick=settings;
  $('#msgClose').onclick=()=>{if(!busy)dialog.close();};
  dialog.oncancel=e=>{if(busy)e.preventDefault();};
  dialog.onclose=()=>{if(!busy)load();};
  $('#msgRefresh').onclick=load;
  $('#msgRead').onclick=()=>change('seen',{items:data.items.filter(x=>!x.future&&!x.seen).map(ref)});
  $('#msgFilters').onsubmit=e=>{
    e.preventDefault();filter.page=1;filter.type=$('#msgType').value;filter.q=$('#msgSearch').value.trim();load();
  };
  $('#msgType').onchange=()=>$('#msgFilters').requestSubmit();
  $('#msgPrev').onclick=()=>{filter.page=Math.max(1,data.page-1);load();};
  $('#msgNext').onclick=()=>{filter.page=data.page+1;load();};
  $('#msgTabs').onclick=e=>{const b=e.target.closest('button');if(b){filter.tab=b.dataset.tab;filter.page=1;load();}};
  $('#msgList').onclick=e=>{
    const b=e.target.closest('[data-msg]');
    if(!b||busy||!here())return;
    const op=b.dataset.msg;
    if(op==='clear'){reset();return load();}
    const x=data.items[+b.closest('article').dataset.pos];
    if(op==='operation')return openOperationBatch(x.route.batch,{id:x.route.id,node:x.route.node});
    if(op==='later')return reminder(x);
    if(op==='finish'&&!confirm(x.future?'取消这条个人提醒？':'完成后将移除这条个人提醒，继续吗？'))return;
    change(op,{items:[ref(x)]});
  };
  load();
}
