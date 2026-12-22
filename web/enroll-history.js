'use strict';

let enrollmentHistorySession=null;
function resetEnrollmentHistory(){
  const dialog=enrollmentHistorySession;
  enrollmentHistorySession=null;
  if(dialog){dialog.close();dialog.remove();}
}

document.addEventListener('visibilitychange',()=>{if(document.hidden)resetEnrollmentHistory();});
window.addEventListener('pagehide',resetEnrollmentHistory);
window.addEventListener('offline',resetEnrollmentHistory);
window.addEventListener('storage',e=>{if(e.key===tokenKey||e.key===null)resetEnrollmentHistory();});

function openEnrollmentHistory(initialNode=''){
  const token=activeToken,hash=location.hash;
  const live=()=>pool&&isAdmin()&&!pool.demo&&!document.hidden&&$('#warning').hidden&&
    token===activeToken&&token===sessionStorage.getItem(tokenKey)&&location.hash===hash;
  if(!live()||enrollmentHistorySession?.open)return;
  if(typeof initialNode!=='string')initialNode='';
  const validID=id=>typeof id==='string'&&executionId(id);
  if(initialNode&&!validID(initialNode))return toast('请核对节点 ID 后再查看接入批次。');
  const owner=pool.user.id,dialog=document.createElement('dialog');
  enrollmentHistorySession=dialog;
  dialog.id='enrollmentHistory';
  dialog.setAttribute('aria-labelledby','ehHeading');
  dialog.innerHTML=`<div class="dialogHead">
    <div class="ehLine"><span class="ehGlyph">${icon('server')}</span>
    <div><h2 id="ehHeading" tabindex="-1">接入批次</h2><p id="ehNote">管理员 · 仅查看接入进度</p></div></div>
    <button id="ehClose" class="simple" aria-label="关闭接入批次">${icon('x')}</button></div>
    <div id="ehBody" tabindex="0" role="region" aria-labelledby="ehHeading"></div>
    <div id="ehFoot"></div>`;
  document.body.append(dialog);
  const get=selector=>dialog.querySelector(selector);
  const body=get('#ehBody'),foot=get('#ehFoot');
  let serial=0,pageNo=1,term=initialNode,status='',search='';
  const active=t=>enrollmentHistorySession===dialog && dialog.open && t===serial && live() && pool.user.id===owner;
  const btn=(id,label,disabled=false)=>`<button type="button" id="eh${id}" ${disabled?'disabled':''}>${label}</button>`;
  const on=(id,fn)=>{const el=get('#eh'+id);if(el)el.onclick=fn;};
  function view(title,html,actions=''){
    get('#ehHeading').textContent=title;
    body.innerHTML=html;
    foot.innerHTML=actions;
    body.scrollTop=0;
    get('#ehHeading').focus({preventScroll:true});
    on('List',()=>list());
  }
  const base='invitations/batches';
  const time=n=>Number.isSafeInteger(n)&&n>0&&n<=8640000000000000;
  const batchID=id=>typeof id==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id);
  const validHeader=row=>batchID(row?.id)&&Number.isSafeInteger(row.seq)&&row.seq>0&&
    time(row.createdAt)&&time(row.expiresAt)&&row.expiresAt>row.createdAt&&typeof row.actor==='string';
  const badBatch=Error('批次数据不完整，请重新查询接入进度。');
  async function read(path,retry,render){
    if(!active(serial))return;
    const t=++serial;
    view('接入批次','<p role="status" class="ehEmpty">正在查询批次…</p>');
    try{
      const data=await request(path);
      if(active(t))render(data);
    }catch(e){
      if(!active(t))return;
      view('接入批次',`<p class="ehEmpty" role="alert">${esc(e===badBatch||e.status?e.message:'网络中断，请重新查询接入进度。')}</p>`,
        btn('List','批次列表')+btn('Retry','重试'));
      on('Retry',retry);
    }
  }
  function list(page=pageNo,node=term){
    if(node&&!validID(node))return toast('请输入完整节点 ID，勿填写接入码或令牌。');
    const query=new URLSearchParams({page,...(node?{node}:{})});
    return read(base+'?'+query,()=>list(page,node),data=>{
      if(data?.page!==page||!Number.isSafeInteger(data.total)||data.total<0||!Array.isArray(data.items)||
        data.items.length!==Math.max(0,Math.min(20,data.total-(page-1)*20))||
        !data.items.every(item=>validHeader(item)&&validID(item.firstNode)&&Number.isSafeInteger(item.count)&&
          item.count>=1&&item.count<=100))throw badBatch;
      pageNo=page;term=node;
      const last=Math.max(1,Math.ceil(data.total/20));
      const rows=data.items.map((item,i)=>`<button class="ehCard ehLink" data-batch="${i}">
        <span><strong>#${item.seq}　${esc(item.firstNode)}${item.count>1?' 等':''}</strong>
        <small>${esc(date(item.createdAt))} · ${esc(item.actor)}</small></span>
        <span class="ehQuantity">${item.count} 台 ${icon('next')}</span></button>`).join('');
      view('接入批次',`<form id="ehSearch"><input type="search" aria-label="准确的节点 ID" maxlength="64" autocomplete="off"
        autocapitalize="none" spellcheck="false" placeholder="输入完整节点 ID" value="${esc(term)}" pattern="[a-zA-Z0-9][a-zA-Z0-9_\\-]{0,63}">
        <button>查询</button>${term?btn('Clear','重置'):''}</form>
        <p class="ehHint">共 ${data.total} 批 · 选择批次核对当前设备状态。仅记录升级后签发的批次，无法再次查看接入码。</p>
        <div class="ehRows">${rows||`<p class="ehEmpty">${term?'没有包含此设备的批次，请核对完整 ID。':'还没有接入批次。首次签发后可在此查看。'}</p>`}</div>`,
        btn('Enroll','返回接入设备')+(last>1?`<div class="ehLine">${btn('Prev','上一页',page<=1)}
          <span>${page} / ${last}</span>${btn('Next','下一页',page>=last)}</div>`:''));
      get('#ehSearch').onsubmit=e=>{
        e.preventDefault();
        list(1,get('#ehSearch input').value.trim());
      };
      on('Prev',()=>list(page-1));on('Next',()=>list(page+1));on('Clear',()=>list(1,''));
      on('Enroll',()=>{resetEnrollmentHistory();$('#addDevice').click();});
      get('.ehRows').querySelectorAll('[data-batch]').forEach(el=>el.onclick=()=>{
        status=''; search='';
        detail(data.items[+el.dataset.batch]);
      });
    });
  }
  const labels={waiting:'待登记',expired:'已过期',claimed:'等首次心跳',offline:'已离线',
    review:'需核对',ready:'已就绪',inactive:'已失效'};
  const hints={waiting:'请在对应的 Mac 启动 Worker，在本机完成预检和登记。',
    expired:'请核对设备 ID，按需为这台 Mac 重新签发。',
    claimed:'已兑换，尚无本次连接记录。检查原机窗口和本机配置。',
    offline:'最近一次心跳已超时。请核对电源、网络和 Worker 进程。',
    inactive:'此批次的登记已撤销、已替换或因恢复而失效。请查阅最近批次。'};
  const reasons={setup:'已收到设备清单，等待管理员勾选接单设置',maintenance:'设备正在维护',paused:'设备已暂停接单',inventory:'缺少设备清单',
    gateway:'请核对 OpenClaw 网关',delivery:'请检查回传队列',policy:'调度策略限制部分智能体',
    unready:'设备尚未就绪，请核对最近探测和智能体授权'};
  const fields={missingAgents:'未上报智能体',extraAgents:'额外上报智能体',missingTags:'缺少标签',
    extraTags:'额外标签',restricted:'受策略限制的智能体'};
  function row(item,expected){
    const messages=[];
    if(item.adjustedSlots!=null){
      expected={slots:item.adjustedSlots};
      messages.push('已按本机更新后的预期核对');
    }
    if(hints[item.state])messages.push(hints[item.state]);
    if(reasons[item.reason])messages.push(reasons[item.reason]);
    if(item.lastSeen){
      for(const [key,name] of Object.entries(fields))
        if(item[key].length&&!(key==='restricted'&&item.reason==='setup'))messages.push(name+' · '+item[key].join('、'));
      if(expected && item.localSlots!==expected.slots)messages.push('本机并发 '+item.localSlots+'，预期 '+expected.slots);
    }
    return `<article class="ehCard" data-state="${item.state}">
      <div class="ehSpread"><strong>${esc(item.name?item.name+' · '+item.id:item.id)}</strong><span class="ehBadge">${labels[item.state]}</span></div>
      ${messages.map(m=>`<p>${esc(m)}</p>`).join('')}
      ${item.lastSeen?`<div class="ehSpread ehLast"><small>${esc(date(item.lastSeen))} 心跳 · 生效并发 ${item.effectiveSlots}</small>
        <a href="#nodes/${esc(item.id)}${item.reason==='setup'||item.mismatch||item.adjustedSlots!=null?'/enrollment':''}">${item.reason==='setup'?'勾选接单设置':item.mismatch?'核对接入差异':item.adjustedSlots!=null?'查看接入预期':'设备详情'} ${icon('next')}</a></div>`:''}</article>`;
  }
  // Every batch fixes a roster and a generation per device. A renewed
  // registration makes that ID inactive in the previous batch.
  function validDetail(header,data){
    if(!validHeader(data)||!time(data.now)||!['id','seq','actor','createdAt','expiresAt'].every(k=>data[k]===header[k])||
      !Array.isArray(data.items)||data.items.length!==header.count)return false;
    const ids=new Set(),counts=Object.fromEntries(Object.keys(labels).map(k=>[k,0]));
    const strings=list=>Array.isArray(list)&&list.every(s=>typeof s==='string'&&portalId.test(s));
    const slots=n=>Number.isInteger(n)&&n>=1&&n<=64;
    const expected=data.expected;
    if(expected!==null&&(!strings(expected?.agents)||!expected.agents.length||!strings(expected.tags)||
      !slots(expected.slots)))return false;
    for(const item of data.items){
      if(!validID(item?.id)||ids.has(item.id.toLowerCase())||typeof item.state!=='string'||!Object.hasOwn(labels,item.state))return false;
      ids.add(item.id.toLowerCase());
      counts[item.state]++;
      if(item.expectationRevision!=null&&(!Number.isSafeInteger(item.expectationRevision)||item.expectationRevision<1))return false;
      if(item.adjustedSlots!=null&&(!item.expectationRevision||!slots(item.adjustedSlots)))return false;
      if(!['ready','review','offline'].includes(item.state))continue;
      const wanted=item.adjustedSlots??expected?.slots;
      if(!time(item.lastSeen)||!slots(item.localSlots)||!slots(item.effectiveSlots)||
        !Object.keys(fields).every(k=>strings(item[k])))return false;
      if(item.state==='ready'&&(item.reason!==null||item.mismatch!==false||item.lastSeen>data.now||
        wanted!=null&&wanted!==item.localSlots||Object.keys(fields).some(k=>item[k].length)))return false;
    }
    return (!term||ids.has(term.toLowerCase()))&&data.items[0].id===header.firstNode&&
      Object.keys(labels).every(k=>counts[k]===data.counts?.[k]);
  }
  const matching=data=>data.items.filter(item=>(!status||item.state===status)&&
    [item.id,item.name||''].some(value=>value.toLowerCase().includes(search.trim().toLowerCase())));
  const ready=items=>items.filter(x=>x.state==='ready').map(x=>x.id);
  async function inspect(header,original,ids){
    if(!ids.length||!active(serial))return;
    const t=++serial;
    view('核对试单范围','<p class="ehEmpty" role="status">正在核对本批登记和就绪状态…</p>');
    const stop=message=>{
      view('核对试单范围',`<p class="ehEmpty" role="alert">${esc(message)}</p>`,
        btn('List','批次列表')+btn('Refresh','刷新进度'));
      on('Refresh',()=>detail(header));
    };
    let data;
    try{data=await request(base+'/'+header.id);}
    catch{
      if(active(t))stop('未能重新读取批次。请在网络恢复后刷新进度。');
      return;
    }
    if(!active(t))return;
    if(!validDetail(header,data)||data.now<original.now||
       !data.items.every((item,i)=>item.id===original.items[i].id&&item.expectationRevision===original.items[i].expectationRevision)||
       JSON.stringify(data.expected)!==JSON.stringify(original.expected))
      return stop('无法核对原批次，请刷新进度后再试。');
    const current=ready(matching(data));
    if(current.length!==ids.length||current.some((id,i)=>id!==ids[i]))
      return stop('就绪范围已变化。请刷新进度并重新确认设备清单。');
    resetEnrollmentHistory();
    if(location.hash!=='#nodes'){
      history.pushState(null,'','#nodes');
      route();
    }
    openReadiness(ids,'',true,data.id);
  }
  function detail(header){
    return read(base+'/'+header.id,()=>detail(header),data=>{
      if(!validDetail(header,data))throw badBatch;
      const {items,expected,counts}=data;
      const summary=expected?
        `<details id="ehExpected"><summary>核对签发时的配置 · ${expected.agents.length} 个智能体 · 并发 ${expected.slots}</summary>
        <p>智能体　${esc(expected.agents.join('、'))}</p><p>标签　${esc(expected.tags.join('、')||'无')}</p>
        <p>以 Worker 当前上报为准。检查本机并发时不计入调度器的额外限额。该记录不会修改设备配置或授权。</p></details>`:
        '<p class="ehHint">签发时未附设备配置。已设置本机预期的设备会按当前预期核对。</p>';
      const options=[option('','全部状态 · '+items.length),...Object.keys(labels).map(k=>option(k,labels[k]+' · '+counts[k]))].join('');
      view('接入批次 #'+data.seq,`<div class="ehHero">
        <div class="ehSpread"><strong>已就绪　${counts.ready} / ${items.length} 台</strong><span>需核对　${counts.review}</span></div>
        <progress max="${items.length}" value="${counts.ready}" aria-label="已就绪设备"></progress>
        <p>${esc(data.actor)} 签发于 ${esc(date(data.createdAt))}</p>
        <p>接入码到期时间　${esc(date(data.expiresAt))}</p></div>
        ${summary}
        <div id="ehFilters"><input type="search" aria-label="筛选批次内的设备" placeholder="搜索节点 ID 或设备名称" autocomplete="off"
          autocapitalize="none" spellcheck="false" maxlength="64" value="${esc(search)}">
          <select aria-label="接入状态">${options}</select></div>
        <p class="ehHint" id="ehMatches" role="status"></p>
        <section id="ehScope" aria-label="本次投产检查范围">
          <div class="ehSpread"><span class="ehNone">已就绪 0 台</span>
            <details><summary></summary><ul></ul></details>
            <button type="button" id="ehCoverage" class="primary" disabled>查看试单覆盖</button></div>
          <p id="ehAdvice"></p>
        </section><div class="ehRows"></div>`,
        btn('List','批次列表')+btn('Refresh',icon('refresh')+'刷新进度'));
      const filter=get('#ehFilters select'),input=get('#ehFilters input');
      filter.value=status;
      function draw(){
        status=filter.value;
        search=input.value;
        const matches=matching(data),ids=ready(matches),details=get('#ehScope details');
        get('#ehMatches').textContent=`筛选结果 ${matches.length} 台 · ${clock(data.now)} 更新 · 就绪后仍须投产检查`;
        details.open=false;
        details.hidden=!ids.length;
        get('#ehScope .ehNone').hidden=!!ids.length;
        get('#ehScope summary').textContent=`已就绪 ${ids.length} 台`;
        get('#ehScope summary').setAttribute('aria-label',`查看 ${ids.length} 台已就绪设备`);
        get('#ehScope ul').innerHTML=ids.map(id=>`<li>${esc(id)}</li>`).join('');
        get('#ehAdvice').textContent=ids.length?
          '仅检查筛选出的已就绪设备。查看报告不会派单。'+
          (encodeURIComponent(ids.join(',')).length>3500?'如代理拒绝长地址，请按节点 ID 缩小范围。':''):
          '当前筛选中没有已就绪设备。可调整筛选或刷新进度。';
        const button=get('#ehCoverage');
        button.disabled=!ids.length;
        button.onclick=()=>inspect(header,data,ids);
        get('.ehRows').innerHTML=matches.map(item=>row(item,expected)).join('')||'<p class="ehEmpty">当前条件下没有设备</p>';
        get('.ehRows').querySelectorAll('a').forEach(a=>a.onclick=()=>resetEnrollmentHistory());
      }
      input.oninput=filter.onchange=draw;
      on('Refresh',()=>detail(header));
      draw();
    });
  }
  on('Close',resetEnrollmentHistory);
  dialog.onclose=()=>{if(enrollmentHistorySession===dialog)resetEnrollmentHistory();};
  dialog.showModal();
  list();
}
