'use strict';

// Keep drafts in this dialog, detached from the background dashboard refresh.
let pricingSession=null;
function resetPricing(){
  const before=pricingSession;
  pricingSession=null;
  if(before){before.close();before.remove();}
}
function openPricing(){
  if(!pool||!isAdmin()||!['models','usage'].includes(page)||pricingSession?.open)return;
  const dialog=document.createElement('dialog'),owner=pool.user.id,token=activeToken;
  pricingSession=dialog;
  dialog.id='pricingDialog';
  dialog.setAttribute('aria-labelledby','pcTitle');
  dialog.innerHTML=`<div class="dialogHead"><div class="pcLine">
    <span class="pcGlyph">${icon('controls')}</span>
    <div><h2 id="pcTitle" tabindex="-1">模型单价</h2><p>美元 / 百万 Token · 仅管理员可改</p></div></div>
    <button class="simple" id="pcClose" aria-label="关闭模型单价">${icon('x')}</button></div>
    <div role="alert" id="pcError" tabindex="-1"></div>
    <div id="pcBody" role="region" tabindex="0" aria-labelledby="pcTitle"></div><div id="pcFoot"></div>`;
  document.body.append(dialog);
  const get=s=>dialog.querySelector(s);
  const body=get('#pcBody'),foot=get('#pcFoot'),error=get('#pcError');
  const kinds={input:'输入',output:'输出',cacheRead:'缓存读取',cacheWrite:'缓存写入'};
  const origin={unknown:'未配置',config:'部署配置',override:'控制台'};
  const money=n=>n==null?'未配置':'$'+n;
  const button=(key,name,primary=false)=>`<button type="button" id="pc${key}"${primary?' class="primary"':''}>${name}</button>`;
  const on=(key,fn)=>{const e=get('#pc'+key);if(e)e.onclick=fn;};
  const active=()=>pricingSession===dialog&&dialog.open&&pool?.user.id===owner&&isAdmin()&&['models','usage'].includes(page)&&
    token===activeToken&&token===sessionStorage.getItem(tokenKey);
  const unsafe=text=>(token&&text.includes(token))||/:\/\/|(?:^|[\s/])(?:sk-|cp_|tk_|gh[pousr]_|github_pat_)[\w-]{12,}/i.test(text);
  const sameRate=(a,b)=>Object.keys(kinds).every(key=>a?.[key]===b?.[key]);
  let serial=0,pending=false,pageNo=1,term='';
  const valid=t=>active()&&t===serial;
  function view(title,html,actions=''){
    get('#pcTitle').textContent=title;
    get('#pcClose').disabled=pending;
    error.textContent='';
    body.innerHTML=html;
    body.scrollTop=0;
    foot.innerHTML=actions;
    get('#pcTitle').focus({preventScroll:true});
    on('Back',()=>list());
    return ++serial;
  }
  function fail(message){error.textContent=message;error.focus({preventScroll:true});}
  function loading(){return view('模型单价','<p class="pcEmpty" role="status">正在读取单价…</p>',button('Back','返回列表'));}
  function failed(t,e,retry){
    if(!valid(t))return;
    view('模型单价','',button('Back','返回列表')+button('Retry','重新读取',true));
    fail(e.status?e.message:'无法连接控制端，请检查网络。');
    on('Retry',retry);
  }
  const demo=pool.demo?'<p class="pcNote">演示环境仅临时保存，请使用模拟价格。</p>':'';
  const policy='<p class="pcNote">新单价用于此后领取的任务。月报保留原价，累计报表会用当前价格重算。这里只做费用估算，不改变供应商账单。</p>';
  const gap=row=>row.missing.length?'缺少'+row.missing.map(k=>kinds[k]).join('、')+'单价':'';
  const ratePair=rate=>`<div class="pcValues">${Object.entries(kinds).map(([k,name])=>`<div><span>${name}</span><strong>${money(rate?.[k])}</strong></div>`).join('')}</div>`;
  async function list(nextPage=pageNo,q=term){
    const t=loading();
    try{
      const r=await request('pricing?'+new URLSearchParams({page:nextPage,q}));
      if(!valid(t))return;
      const last=Math.max(1,Math.ceil(r.total/20));
      if(nextPage>last)return list(last,q);
      pageNo=r.page;term=q;
      const entries=r.items.map((row,i)=>`<button type="button" class="pcCard" data-pc="${i}">
        <span class="pcModel"><strong>${esc(row.model)}</strong>
        <small>${row.reports?'回传 '+row.reports+' 次 · 最近 '+esc(date(row.lastAt)):'尚无模型用量回传'}</small>
        ${gap(row)?`<small class="pcGapNote">${gap(row)}</small>`:''}</span>
        <span class="pcRate"><small>输入 / 输出</small><strong>${row.rate?money(row.rate.input)+' / '+money(row.rate.output):'待设置'}</strong></span>
        <span class="pcChip ${row.origin}">${origin[row.origin]}</span>${icon('next')}</button>`).join('');
      view('模型单价',`${demo}<div class="pcIntro"><div><h3>${term?'搜索匹配 ':''}${r.total} 个模型 · ${r.unconfigured} 个未配置 · ${r.incomplete} 个缺缓存价</h3>
        <p>根据历史回传优先显示当前缺价的模型。选择一行查看单价和修改记录。</p></div>${button('Add',icon('add')+'添加模型',true)}</div>
        <form id="pcFind" autocomplete="off"><input aria-label="搜索模型" placeholder="搜索供应商或模型" maxlength="301" type="search" value="${esc(term)}"><button>搜索</button>${term?button('Clear','清空'):''}</form>
        <div class="pcRows">${entries||`<div class="pcEmpty"><strong>${term?'没有匹配的模型':'还没有模型记录'}</strong><p>可按合同填写单价。智能体回传模型标识后，它也会出现在这里。</p></div>`}</div>${policy}`,
        last>1?button('Prev','上一页')+`第 ${pageNo} / ${last} 页`+button('Next','下一页'):'');
      if(last>1){get('#pcPrev').disabled=pageNo===1;get('#pcNext').disabled=pageNo===last;}
      on('Prev',()=>list(pageNo-1));on('Next',()=>list(pageNo+1));on('Clear',()=>list(1,''));
      get('#pcFind').onsubmit=e=>{
        e.preventDefault();
        const field=get('#pcFind input'),value=field.value.trim();
        if(unsafe(value)){field.value='';return fail('已清空可疑输入。请只输入模型或供应商名称，切勿填写网址或凭据。');}
        list(1,value);
      };
      on('Add',start);
      body.querySelectorAll('[data-pc]').forEach(el=>el.onclick=()=>loadModel(r.items[+el.dataset.pc].model));
    }catch(e){failed(t,e,()=>list(nextPage,q));}
  }
  function start(){
    view('添加模型',`<form id="pcModel" autocomplete="off"><label>模型标识<input name="model" required maxlength="301" placeholder="provider/model" autocapitalize="none" spellcheck="false"></label>
      <p>填写 Worker 回传的供应商和模型标识，区分大小写。例如 example/assistant。请勿输入网址或密钥。</p>
      <p>下一步会先核对已有配置，不会保存任何变更。</p></form>`,
      button('Back','返回列表')+'<button form="pcModel" type="submit" class="primary">核对模型</button>');
    get('#pcModel').onsubmit=e=>{
      e.preventDefault();
      const value=e.target.elements.model.value.trim();
      if(unsafe(value)||!/^[a-zA-Z0-9_.:-]{1,100}\/[a-zA-Z0-9_.:/@+-]{1,200}$/.test(value))
        return fail('请核对 provider/model 格式，不要输入密钥或网址。');
      loadModel(value);
    };
  }
  async function loadModel(model,notice='',retained=null){
    const t=loading();
    try{
      const r=await request('pricing?model='+encodeURIComponent(model));
      if(r?.model!==model||typeof r.revision!=='string'||!Array.isArray(r.history)||!Array.isArray(r.missing))throw Error();
      if(valid(t))edit(r,r.rate,notice,retained);
    }catch(e){failed(t,e,()=>loadModel(model,notice,retained));}
  }
  function edit(r,draft,notice='',retained=null){
    const title=`<div class="pcLine"><span class="pcChip ${r.origin}">${origin[r.origin]}</span><h3>${esc(r.model)}</h3></div>`;
    const history=r.history.map(h=>`<li><div><strong>${h.action==='set'?'设置':'撤回'} · ${esc(h.actor)}</strong><small>${esc(date(h.at))} · #${h.seq}</small></div>
       <p>${Object.entries(kinds).map(([k,name])=>name+' '+money(h.previous?.[k])+' → '+money(h.rate?.[k])).join('　')}</p></li>`).join('');
    view('维护单价',`${notice?`<div id="pcSaved" role="status">${esc(notice)}</div>`:''}${title}
       ${retained&&!sameRate(retained,r.rate)?`<details class="pcBase"><summary>核对上次提交的草稿</summary>
         <p>下方输入框为最新单价。带入草稿会替换输入框，核对并确认后才会保存。</p>
         ${ratePair(retained)}${button('Restore','带入上次草稿')}</details>`:''}
       ${gap(r)?`<p class="pcGapNote">当前${gap(r)}。核对合同后补齐，历史月报保持原价。</p>`:''}
       <form id="pcForm" autocomplete="off"><div class="pcGrid">${Object.entries(kinds).map(([k,name])=>`<label>${name}${k.startsWith('cache')?'（可选）':''}
          <input type="number" step="any" min="0" inputmode="decimal" name="${k}" value="${esc(draft?.[k])}" ${k.startsWith('cache')?'placeholder="未知时留空"':'required'}></label>`).join('')}</div>
       <p>输入和输出必填。仅在确认免费时填写 0。发生缓存用量但缺少对应价格时，该次费用会标为未计价。</p></form>
       ${r.origin==='override'?`<details class="pcBase"><summary>部署配置与撤回</summary>${ratePair(r.base)}
         <p>撤回后沿用当前部署配置。配置为空时，此后领取的新任务会缺少价格。</p>${button('Undo','撤回控制台单价')}</details>`:''}
       ${history?`<details class="pcHistory"><summary>最近变更 · ${r.history.length} 条</summary><ol>${history}</ol></details>`:''}${policy}`,
       button('Back','返回列表')+'<button id="pcReview" form="pcForm" type="submit" class="primary">核对变更</button>');
    on('Restore',()=>edit(r,retained));
    on('Undo',()=>review(r,'reset',r.base,Object.fromEntries(new FormData(get('#pcForm')))));
    get('#pcForm').onsubmit=e=>{
      e.preventDefault();
      const value={};
      for(const key of Object.keys(kinds)){
        const input=e.target.elements[key];
        if(input.value==='')continue;
        if(!Number.isFinite(input.valueAsNumber)||input.valueAsNumber<0)return fail('请填写有效的非负数。');
        if(input.valueAsNumber===0&&/[1-9]/.test(input.value.split(/[eE]/)[0]))
          return fail(kinds[key]+'单价过小，已被舍入为 0。请核对计价单位和小数位。');
        value[key]=input.valueAsNumber;
      }
      if(r.origin==='override'&&sameRate(value,r.rate))return fail('当前控制台单价没有变化，请先修改单价。');
      review(r,'set',value);
    };
  }
  function review(r,action,next,draft=next){
    const undo=action==='reset';
    const cautions=[];
    for(const [key,label] of Object.entries(kinds)){
      const before=r.rate?.[key],after=next?.[key];
      if(before===after)continue;
      if(after==null)cautions.push(label+'单价将清空，产生对应费用时可能无法计价。');
      else if(after===0)cautions.push(label+'将按免费处理。');
      else if(before>0&&(after/before>=10||after/before<=.1))
        cautions.push(label+'单价变动达到 10 倍或更多，请核对币种和每百万 Token 的单位。');
    }
    if(!undo&&r.origin==='config'&&sameRate(r.rate,next))cautions.push('保存后会固定当前价格，后续部署配置的改动需撤回控制台单价后才能生效。');
    const t=view(undo?'确认撤回':'确认设置单价',`${demo}<h3>${esc(r.model)}</h3>
      <div class="pcCompare"><div><span>计价项</span><span>当前单价</span><span>变更后</span></div>
      ${Object.entries(kinds).map(([key,label])=>`<div><span>${label}</span><span>${money(r.rate?.[key])}</span><strong>${money(next?.[key])}</strong></div>`).join('')}</div>
      ${cautions.length?`<p class="pcGapNote" role="status">${cautions.join(' ')}</p>`:''}
      ${policy}<label class="tick pcConsent"><input type="checkbox" autocomplete="off" id="pcConsent">
      已核对模型、计价单位和${undo?'撤回后的配置':'合同单价'}</label>`,
      button('Edit','返回核对')+button('Commit',undo?'确认撤回':'确认保存',true));
    const consent=get('#pcConsent'),submit=get('#pcCommit');
    submit.disabled=true;
    consent.onchange=()=>submit.disabled=!consent.checked;
    on('Edit',()=>edit(r,draft));
    on('Commit',async()=>{
      if(!valid(t)||pending||!consent.checked)return;
      pending=true;
      const ticket=view('模型单价','<p class="pcEmpty" role="status">正在保存，请勿重复操作…</p>');
      try{
        const result=await request('pricing',{model:r.model,revision:r.revision,confirm:true,action,...(undo?{}:{rate:next})});
        if(result?.model!==r.model||!Number.isSafeInteger(result.seq)||!sameRate(result.rate,next))throw Error();
        if(!valid(ticket))return;
        pending=false;
        refresh(false);
        await loadModel(r.model,undo?'已撤回控制台单价':'已保存，新领取的任务使用当前价格');
      }catch(e){
        if(!valid(ticket))return;
        pending=false;
        view('核对当前价格',policy,button('Back','返回列表')+button('Reload','读取最新单价',true));
        fail(e.status&&e.status<500?e.message:'保存结果未知。请读取最新单价并核对变更记录，不会自动重复提交。');
        on('Reload',()=>loadModel(r.model,'',undo?null:next));
      }
    });
  }
  dialog.oncancel=e=>{if(pending)e.preventDefault();};
  dialog.onclose=()=>{if(pricingSession===dialog)resetPricing();};
  on('Close',()=>{if(!pending)resetPricing();});
  dialog.showModal();
  list();
}
