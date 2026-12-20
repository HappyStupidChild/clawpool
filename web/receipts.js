'use strict';

// Request numbers live only in the current foreground dialog. The standard
// task detail is fetched separately, and only after an explicit action.
let appReceiptSession=null;
function resetAppReceipts(){
  const old=appReceiptSession;
  appReceiptSession=null;
  old?.dispose();
}

function openAppReceipts(appId){
  if(!pool||page!=='apps'||!isAdmin()||document.hidden)return;
  const app=appById(appId);
  if(!app)return;
  resetAppReceipts();
  const owner=pool.user.id,signal=new AbortController(),listen={signal:signal.signal};
  const dialog=document.createElement('dialog');
  const demo=pool.demo&&app.id==='approval-lab';
  dialog.id='receiptsDialog';
  dialog.setAttribute('aria-labelledby','arTitle');
  dialog.innerHTML=`<div class="arHead">
      <span>${icon('check')}</span>
      <div><h2 id="arTitle" tabindex="-1">核对回执</h2>
        <p>${esc(app.name)} · ${esc(app.id)}</p></div>
      <button type="button" class="simple" aria-label="关闭核对回执" id="arClose">${icon('x')}</button>
    </div>
    <form id="arForm" autocomplete="off" novalidate>
      <div class="arCaption"><label for="arInput">原业务请求号</label>
        <small id="arCount" aria-live="polite"></small></div>
      <p id="arHint">粘贴外部平台提交时的 requestId。区分大小写，多个号码可用换行、逗号或空格分隔。</p>
      <textarea id="arInput" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"
        aria-describedby="arHint arMessage" placeholder="order-001&#10;order-002&#10;order-003"></textarea>
      <div id="arMessage" role="alert" hidden></div>
      <p>仅查询此应用的记录，不提交任务。请勿输入令牌或任务正文。关闭窗口或切到后台会清空本次查询。</p>
      <div class="arBar">
        ${demo?'<button id="arDemo" type="button" class="simple">填入 3 个演练请求号</button>':''}
        <button id="arClear" type="button" class="simple">清空</button>
        <button id="arCheck" type="submit" class="primary">${icon('searchIcon')}核对回执</button>
      </div>
    </form>
    <div id="arResults" hidden></div>`;
  document.body.append(dialog);
  const field=name=>dialog.querySelector('#ar'+name);
  const form=field('Form'),input=field('Input'),check=field('Check'),results=field('Results'),note=field('Message');
  let items=[],filter='all',generation=0,pending=false;
  const session=appReceiptSession={dispose,offline(){
    if(pending||!results.hidden)failed('连接已中断，请恢复网络后重新核对。');
  },matches(job){
    return active()&&!pending&&job?.appId===app.id&&items.some(item=>
      item.found&&item.id===job.id&&item.requestId===job.appRequestId);
  }};
  const active=()=>appReceiptSession===session&&dialog.open&&!document.hidden&&page==='apps'&&
    pool?.user.id===owner&&isAdmin()&&appById(app.id);
  function clearDetail(){
    if(selected?.fromReceipt)clearScopedDetail();
  }
  function clear(){
    generation++;
    pending=false;
    items=[];
    filter='all';
    input.value='';
    form.hidden=false;
    results.hidden=true;
    results.replaceChildren();
    clearDetail();
  }
  function dispose(){
    signal.abort();
    clear();
    dialog.close();
    dialog.replaceChildren();
    dialog.remove();
  }
  function parse(){
    const value=input.value;
    const ids=value.split(/[\s,，、]+/u,52).filter(Boolean);
    let error='';
    if(ids.length>50)error='一次最多核对 50 个请求号，请分批查询。';
    else if(/cp_[a-zA-Z0-9_-]{43}/.test(value)||/^\s*bearer\s+\S{32,}/i.test(value)||(activeToken&&value.includes(activeToken)))
      error='请移除令牌或认证信息，只填写原请求号。';
    else if(ids.some(id=>!portalId.test(id)))
      error='每个请求号为 1 至 64 位，以字母或数字开头，只能含字母、数字、短横线和下划线。';
    else if(new Set(ids).size!==ids.length)error='有重复的请求号，请去重后再查询。';
    return {ids,error};
  }
  function notify(message=''){
    note.hidden=!message;
    note.textContent=message;
  }
  function update(message=''){
    const {ids,error}=parse();
    field('Count').textContent=ids.length>50?'超过 50 个':ids.length+' / 50';
    check.disabled=pending||!!error||!ids.length;
    check.innerHTML=pending?'正在核对…':icon('searchIcon')+'核对回执';
    input.setAttribute('aria-invalid',String(!!error));
    field('Clear').disabled=!input.value;
    notify(error||message);
  }
  function edit(){
    clearDetail();
    generation++;
    pending=false;
    filter='all';
    items=[];
    results.hidden=true;
    results.replaceChildren();
    form.hidden=false;
    update();
    input.focus();
  }
  function hide(){
    clear();
    update('已切到后台，本次查询已清空，请重新输入请求号。');
  }
  function failed(message){
    clearDetail();
    generation++;
    pending=false;
    items=[];
    results.hidden=true;
    results.replaceChildren();
    form.hidden=false;
    update(message);
    check.innerHTML=icon('refresh')+'重新核对';
  }
  function valid(data,ids){
    const validId=id=>typeof id==='string'&&portalId.test(id)&&!/cp_[a-zA-Z0-9_-]{43}/.test(id);
    const time=ms=>Number.isSafeInteger(ms)&&ms>=0;
    const jobs=new Set();
    return Array.isArray(data?.items)&&Object.keys(data).length===1&&data.items.length===ids.length&&data.items.every((item,i)=>{
      if(item?.requestId!==ids[i]||typeof item.found!=='boolean')return false;
      if(!item.found)return Object.keys(item).length===2;
      if(!validId(item.id)||jobs.has(item.id))return false;
      jobs.add(item.id);
      const success=item.status==='succeeded';
      if(success?!['','empty','truncated','invalid','omitted'].includes(item.outputWarning):Object.hasOwn(item,'outputWarning'))return false;
      return Object.keys(item).length===(success?9:8)&&validId(item.capability)&&typeof item.status==='string'&&Object.hasOwn(states,item.status)&&
        time(item.createdAt)&&time(item.updatedAt)&&typeof item.needsReview==='boolean'&&
        (item.status==='cancelled'||item.needsReview===(item.status==='review'));
    });
  }
  function itemRow(item){
    const {requestId,id,status,found,capability}=item;
    const resolved=status==='cancelled'&&item.needsReview;
    return `<article class="arRow" data-state="${found?status:'missing'}">
      <div class="arNumber"><strong>${esc(requestId)}</strong>
        ${found?' <small>能力 · '+esc(capability)+'</small>':''}</div>
      <div class="arStatus">${found?pill(status):'<span class="arMissing">未查到</span>'}
        ${resolved?'<small>已核查结案</small>':''}${resultHint(item)}</div>
      ${found?`<div class="arTime"><span>更新　${esc(date(item.updatedAt))}</span>
        <small>提交　${esc(date(item.createdAt))}</small></div>
        ${action('job',id,'任务详情'+icon('next'))}`:
        '<p class="arAbsent">请核对来源应用和原请求号，稍后再查。</p>'}
    </article>`;
  }
  function applyFilter(key){
    clearDetail();
    filter=key;
    const matches=items.filter(item=>key==='all'||key==='found'&&item.found||
      key==='missing'&&!item.found||key==='review'&&(item.needsReview||item.outputWarning));
    for(const b of results.querySelectorAll('[data-ar-filter]'))
      b.setAttribute('aria-pressed',String(b.dataset.arFilter===key));
    field('Shown').textContent=matches.length+' 条';
    field('Rows').innerHTML=matches.map(itemRow).join('')||'<p class="arBlank">没有符合该条件的回执。</p>';
    for(const button of results.querySelectorAll('[data-action=job]'))button.disabled=pending;
    dialog.scrollTop=0;
  }
  function show(){
    const found=items.filter(item=>item.found).length;
    const reviews=items.filter(item=>item.needsReview||item.outputWarning).length;
    const metric=(key,label,count)=>`<button type="button" data-ar-filter="${key}" aria-controls="arRows">
      <span>${label}</span><strong>${count}</strong></button>`;
    form.hidden=true;
    results.hidden=false;
    results.innerHTML=`<div class="arMetrics" role="group" aria-label="按回执筛选">
        ${metric('all','全部',items.length)}${metric('found','已查到',found)}
        ${metric('missing','未查到',items.length-found)}${metric('review','需核实',reviews)}
      </div>
      <p class="arCaution">${icon('clock')}<span>「需核实」包括待核查、已核查结案和返回内容需核对的任务。未查到回执不能证明提交失败，请勿自动重投。</span></p>
      <div class="arCaption"><h3>核对明细 <span id="arShown" aria-live="polite"></span></h3>
        <small>按输入顺序 · 核对于 ${esc(clock(Date.now()))}</small></div>
      <div id="arRows"></div>
      <div class="arBar">
        <button type="button" id="arEdit">编辑请求号</button>
        <button type="button" id="arRefresh" class="primary">${icon('refresh')}重新核对</button>
      </div>`;
    field('Edit').onclick=edit;
    field('Refresh').onclick=lookup;
    applyFilter(filter);
    field('Title').focus({preventScroll:true});
  }
  async function lookup(){
    if(!active()||pending)return;
    const {ids,error}=parse();
    if(error||!ids.length)return update('请填写原请求号。');
    const ticket=++generation;
    clearDetail();
    pending=true;
    if(!form.hidden){
      input.blur();
      update();
    }else{
      for(const button of results.querySelectorAll('[data-action=job]'))button.disabled=true;
      field('Refresh').disabled=true;
      field('Refresh').textContent='正在核对…';
    }
    try{
      const data=await request(appEndpoint(app.id,'receipts'),{requestIds:ids,includeOutputWarnings:true});
      if(ticket!==generation||!active())return;
      if(!valid(data,ids))return failed('回执不完整或顺序异常，请重新核对。');
      items=data.items;
      pending=false;
      show();
    }catch(err){
      if(ticket!==generation||!active())return;
      failed(err.status===403?'当前账号没有核对权限。':err.status===404?'应用不存在，请刷新应用列表。':
        '未能读取回执，请检查连接后重新核对。');
    }
  }
  dialog.onclose=()=>{if(appReceiptSession===session)resetAppReceipts();};
  field('Close').onclick=resetAppReceipts;
  field('Clear').onclick=()=>{clear();update();input.focus();};
  if(demo)field('Demo').onclick=()=>{
    input.value='demo-report\ndemo-translate\ndemo-layout';
    edit();
  };
  form.onsubmit=event=>{event.preventDefault();lookup();};
  input.oninput=()=>{generation++;pending=false;update();};
  results.onclick=event=>{
    const button=event.target.closest('[data-ar-filter]');
    if(button)applyFilter(button.dataset.arFilter);
  };
  document.addEventListener('visibilitychange',()=>{if(document.hidden)hide();},listen);
  window.addEventListener('pagehide',hide,listen);
  window.addEventListener('storage',e=>{if(e.key===tokenKey||e.key===null)resetAppReceipts();},listen);
  update();
  dialog.showModal();
  field('Title').focus({preventScroll:true});
}
