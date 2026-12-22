'use strict';

// Budget screens own their reads and drafts. Background state refreshes update
// the overview reminder without replacing an open editor or confirmation.
let budgetDialog=null;
function resetBudgets(){
  const dialog=budgetDialog;
  budgetDialog=null;
  if(dialog){dialog.close();dialog.replaceChildren();dialog.remove();}
}
function openBudgets(){
  if(!pool||!canOperate()||budgetDialog?.open)return;
  const owner=pool.user.id,admin=isAdmin(),origin=page,token=activeToken;
  const dialog=budgetDialog=document.createElement('dialog');
  dialog.id='budgetsDialog';
  dialog.setAttribute('aria-labelledby','bdTitle');
  dialog.innerHTML=`<div class="dialogHead">
    <div class="bdHeading"><span>${icon('usage')}</span>
      <div><h2 id="bdTitle" tabindex="-1">部门月预算</h2>
      <p>${pool.demo?'模拟环境 · 重启清空':admin?'按上海时间统计':'运维只读'} · 仅提醒，不拦截任务</p></div>
    </div>
    <button type="button" id="bdClose" class="simple" aria-label="关闭部门预算">${icon('x')}</button></div>
    <p id="bdError" role="alert" tabindex="-1"></p>
    <div id="bdBody" role="region" tabindex="0" aria-labelledby="bdTitle"></div>
    <div id="bdFoot"></div>`;
  document.body.append(dialog);
  const get=id=>dialog.querySelector('#bd'+id);
  const body=get('Body'),foot=get('Foot'),error=get('Error');
  const btn=(name,label,style='')=>`<button type="button" id="bd${name}" class="${style}">${label}</button>`;
  const on=(name,fn)=>{const b=get(name);if(b)b.onclick=fn;};
  const active=()=>budgetDialog===dialog && dialog.open && pool?.user?.id===owner &&
    page===origin && canOperate() && admin===isAdmin() && token===activeToken && token===sessionStorage.getItem(tokenKey);
  let seq=0,pending=false,data,search='',filter='all',size=12;
  const valid=t=>active()&&t===seq;
  const statuses={all:'全部状态',exceeded:'达到预算',warning:'预警',incomplete:'用量不完整',ok:'正常',unconfigured:'未设置'};
  const monthPattern=/^20\d{2}-(?:0[1-9]|1[0-2])$/;
  const shift=(month,offset)=>{
    const d=new Date(month+'-01T00:00Z');
    d.setUTCMonth(d.getUTCMonth()+offset);
    return d.toISOString().slice(0,7);
  };
  const num=n=>n==null?'待核对':n.toLocaleString('zh-CN');
  const usd=n=>n==null?'待核对':n>0&&n<1e-6?'小于 $0.000001':
    '$'+n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:6});
  const when=ms=>new Date(ms).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
  const configured=item=>item.limitUsd!=null||item.limitTokens!=null;
  const labels=new Map((pool.organization?.departments||[]).filter(d=>d.id).map(d=>[d.id,agentWithId(d.name,d.id)]));
  const nameOf=row=>labels.get(row.department)??row.department??'未记录部门';
  function screen(title,html,actions=''){
    get('Title').textContent=title;
    error.textContent='';
    body.innerHTML=html;
    foot.hidden=false;
    foot.innerHTML=actions;
    body.scrollTop=0;
    get('Title').focus({preventScroll:true});
    on('Back',()=>list(data.month));
    return ++seq;
  }
  function fail(message){
    error.textContent=message;
    error.focus({preventScroll:true});
  }
  function readError(e,retry){
    screen('部门月预算','<p class="bdEmpty">未读取到最新记录，请重新查询。</p>',btn('Retry','重试读取','primary'));
    fail(e.status?e.message:'无法连接控制端，请检查网络。');
    on('Retry',retry);
  }
  on('Close',resetBudgets);
  dialog.oncancel=e=>{if(pending)e.preventDefault();};
  dialog.onclose=()=>{if(budgetDialog===dialog)resetBudgets();};
  dialog.showModal();

  function meter(row,isUsd){
    const u=row.usage,limit=isUsd?row.limitUsd:row.limitTokens,format=isUsd?usd:num;
    const partial=isUsd?u.costUsd==null:u.tokens==null;
    const value=isUsd?u.knownCostUsd:u.knownTokens;
    const unknown=partial&&(value==null||(isUsd?!u.priced:!value));
    const label=isUsd?'已知费用':'已知 Token';
    const amount=value==null?'超出精度':unknown?'待核对':format(value);
    const measured=limit!=null&&!unknown;
    let percent='',tone='normal';
    if(measured){
      // Use the same USD tolerance and exact token thresholds as the controller.
      const reached=pct=>isUsd?value>=limit*pct/100*(1-4*Number.EPSILON):
        BigInt(value)*100n>=BigInt(limit)*BigInt(pct);
      tone=reached(100)?'over':reached(row.warningPct)?'warn':'normal';
      // Never round an amount just below a configured threshold up to it.
      const tenths=isUsd?Math.floor(value/limit*1000+1e-9):Number(BigInt(value)*1000n/BigInt(limit));
      const pct=tone==='over'?Math.max(100,tenths/10):
        Math.min(tone==='warn'?99.9:row.warningPct-0.1,tenths/10);
      percent=pct>9999?'超 9,999%':value>0&&!pct?'不足 0.1%':num(pct)+'%';
    }
    return `<div class="bdMeter ${tone}">
      <div><span>${label}</span><span><strong>${amount}</strong>${partial&&!unknown?' · 部分':''}${limit!=null?' / '+format(limit):' · 未设限额'}</span></div>
      ${measured?`<div><progress aria-label="${label}已用比例" value="${Math.min(value,limit)}" max="${limit}"></progress><b>${percent}</b></div>`:''}
    </div>`;
  }
  function card(row,i){
    const {status,usage:u,editable,incomplete}=row;
    const warnings=[u.unpriced&&'未计价 '+num(u.unpriced)+' 次',u.unreported&&'未回传 '+num(u.unreported)+' 次',
      u.legacy&&'旧记录 '+num(u.legacy)+' 次'].filter(Boolean);
    const notice=warnings.length?warnings.join(' · '):incomplete?'用量不完整，请查看月报核对。':
      u.reported?'已回传 '+num(u.reported)+' 次':'当月暂无执行记录';
    return `<article class="bdCard" data-department="${esc(row.department)}" data-status="${esc(status)}">
      <div class="bdLine"><h3>${esc(nameOf(row))}</h3><span class="bdBadge"><i class="dot"></i>${statuses[status]}</span></div>
      ${meter(row,true)}${meter(row,false)}
      <div class="bdNote${warnings.length||incomplete?' bdGap':''}">${notice}${incomplete&&status!=='incomplete'?' · 用量不完整':''}</div>
      <div class="bdCardFoot">
        <span>${configured(row)?'预警线 '+row.warningPct+'%':!editable?'仅供核对':''}</span>
        <button type="button" class="simple" data-bd-ledger="${i}">查看月报</button>
        ${editable?`<button type="button" class="simple" data-bd-history="${i}">历史</button>`:''}
        ${admin&&editable?`<button type="button" data-bd-edit="${i}">${configured(row)?'编辑':'设置'}</button>`:''}
      </div></article>`;
  }
  function cards(){
    const word=search.trim().toLowerCase();
    const rows=data.items.filter(r=>nameOf(r).toLowerCase().includes(word)&&
      (filter==='all'||(filter==='incomplete'?r.incomplete:r.status===filter)));
    get('Matches').textContent='匹配 '+rows.length+' / '+data.items.length+' 项';
    get('Cards').innerHTML=rows.length?rows.slice(0,size).map(card).join(''):
      `<div class="bdEmpty">${data.items.length?'没有符合筛选条件的部门。':admin?'尚无部门记录。可直接新增部门预算。':'尚无部门记录。'}</div>`;
    get('More').hidden=size>=rows.length;
    get('Cards').onclick=e=>{
      const b=e.target.closest('button');
      if(!b||!active())return;
      if(b.hasAttribute('data-bd-edit'))return editBudget(rows[b.dataset.bdEdit]);
      if(b.hasAttribute('data-bd-history'))return history(rows[b.dataset.bdHistory]);
      if(b.hasAttribute('data-bd-ledger'))openLedger({month:data.month,department:rows[b.dataset.bdLedger].department});
    };
  }
  async function list(month,notice='',retained=null){
    if(!active())return;
    const ticket=screen('部门月预算','<p class="bdEmpty" role="status">正在核对各部门用量…</p>');
    let latest;
    try{
      latest=await request('budgets'+(month?'?month='+month:''));
      if(!latest?.summary||!Array.isArray(latest.items)||latest.zone!=='Asia/Shanghai'||!monthPattern.test(latest.month)||
          (month&&latest.month!==month))throw Error();
    }catch(e){if(valid(ticket))readError(e,()=>list(month,notice,retained));return;}
    if(!valid(ticket))return;
    data=latest;
    if(admin&&retained?.month===data.month&&retained.action==='set'){
      const current=data.items.find(r=>r.department===retained.department);
      if(current&&!current.editable)notice='当前部门仅供核对，未带入草稿。';
      else if(current&&sameLimits(current,retained))notice='当前额度与上次提交的草稿一致，请查看变更历史核对。';
      else return editBudget(current,retained,true);
    }
    const s=data.summary;
    const stat=(key,title)=>`<div><strong>${num(s[key])}</strong><span>${title}</span></div>`;
    screen('部门月预算',`
      <form id="bdPeriod" autocomplete="off">
        <div class="bdMonth">${btn('Earlier',icon('next'))}
          <input type="month" name="month" aria-label="预算月份" min="2000-01" max="2099-12" required
            maxlength="7" value="${esc(data.month)}" placeholder="YYYY-MM">
          ${btn('Later',icon('next'))}
        </div>
        <button id="bdQuery" type="submit">${icon('refresh')}查询</button>${btn('Current','本月','simple')}
      </form>
      <p id="bdDirty" hidden>月份已变更，请查询后再查看和设置预算。</p>
      <div id="bdList">
        ${notice?`<p class="bdNotice" role="status">${esc(notice)}</p>`:''}
        <div class="bdSummary">${stat('configured','已设置')}${stat('exceeded','达到预算')}${stat('warning','预警')}${stat('incomplete','用量不完整')}</div>
        <div class="bdLine bdSub"><span>以上统计含当月全部部门 · 未设置 ${s.unconfigured} 项 · 数据不完整的部门可同时触发提醒</span></div>
        <div class="bdFilters">
          <div class="find">${icon('searchIcon')}<input type="search" id="bdSearch" aria-label="搜索部门" placeholder="搜索部门" value="${esc(search)}"></div>
          <select id="bdFilter" aria-label="预算状态">${options(statuses)}</select>
          ${admin?btn('Add',icon('add')+'新增预算','primary'):''}
        </div>
        <div id="bdCards"></div>
        ${btn('More','显示更多')}
        <details class="bdHelp"><summary>统计口径和数据缺口</summary>
          <p>上海时间每月独立统计，费用按领取时的部门和模型单价估算。费用和 Token 分别与限额比较，任一项达到预警线或限额就会提醒。未设置限额的维度不参与预警。</p>
          <p>未计价包括缺少单价、用量明细不全或缺少历史单价的旧记录。未回传按执行结束月份列出，补传后归入收到结果的月份。已知数据可能偏低，详情请查月报。</p>
          <p>用量不完整只统计已设置限额且对应数据有缺口的部门。未记录部门的执行可查看月报，不能直接设置预算。预算只用于提醒，不会阻止派单。</p>
        </details>
      </div>`,`<span id="bdMatches" role="status"></span><span>${esc(when(data.generatedAt))} · 上海时间</span>`);
    const period=get('Period'),field=period.elements.month;
    get('Earlier').setAttribute('aria-label','上个月');
    get('Later').setAttribute('aria-label','下个月');
    get('Earlier').disabled=data.month==='2000-01';
    get('Later').disabled=data.month==='2099-12';
    const query=offset=>{
      const value=field.value;
      if(!monthPattern.test(value))return fail('请填写 2000-01 至 2099-12 之间的月份。');
      const target=shift(value,offset);
      if(!monthPattern.test(target))return fail('月份超出可选范围。');
      size=12;list(target);
    };
    field.onchange=field.oninput=()=>{
      error.textContent='';
      const dirty=field.value!==data.month;
      get('List').hidden=foot.hidden=dirty;
      get('Dirty').hidden=!dirty;
    };
    period.onsubmit=e=>{e.preventDefault();query(0);};
    on('Earlier',()=>query(-1));on('Later',()=>query(1));
    on('Current',()=>{size=12;list();});
    on('Add',()=>editBudget());
    on('More',()=>{size+=12;cards();});
    get('Filter').value=filter;
    get('Search').oninput=e=>{search=e.target.value;size=12;cards();};
    get('Filter').onchange=e=>{filter=e.target.value;size=12;cards();};
    cards();
  }

  const identity=department=>`<div class="bdIdentity"><small>${data.month} · 上海时间</small><h3>${esc(nameOf({department}))}</h3></div>`;
  const limitFields=['limitUsd','limitTokens','warningPct'];
  const sameLimits=(a,b)=>limitFields.every(k=>a[k]===b[k]);
  const back=()=>btn('Back','返回列表');
  const limits=row=>`<div><span>费用限额</span><b>${row.limitUsd==null?'未设置':usd(row.limitUsd)}</b></div>
    <div><span>Token 限额</span><b>${row.limitTokens==null?'未设置':num(row.limitTokens)}</b></div>
    <div><span>预警线</span><b>${configured(row)?row.warningPct+'%':'—'}</b></div>`;
  async function history(item){
    const ticket=screen('预算变更历史','<p class="bdEmpty" role="status">正在读取变更历史…</p>',back());
    const {department}=item;
    let result;
    try{
      result=await request('budgets/history?'+new URLSearchParams({month:data.month,department}));
      if(result?.month!==data.month||result.department!==department||!Array.isArray(result.items))throw Error();
    }
    catch(e){
      if(!valid(ticket))return;
      screen('预算变更历史',identity(department),back()+btn('Retry','重试读取'));
      on('Retry',()=>history(item));
      fail(e.status?e.message:'无法读取历史记录，请检查网络。');
      return;
    }
    if(!valid(ticket))return;
    screen('预算变更历史',`<div id="bdHistory">${identity(department)}
      <p>最近 30 次设置和删除记录，按最新变更排序。</p>
      ${result.items.map(row=>`<article class="bdLog">
        <div class="bdLine"><strong>${row.action==='remove'?'删除预算':'设置预算'} · 版本 ${row.revision}</strong>
          <small>${esc(when(row.at))}</small></div>
        <p>操作人　${esc(row.actor)}</p>
        ${row.action==='remove'?'':`<div class="bdLimits">${limits(row)}</div>`}
      </article>`).join('')||'<p class="bdEmpty">该部门本月没有预算变更记录。</p>'}</div>`,back());
  }

  function editBudget(item,draft=item,restored=false){
    if(!active()||!admin||(item&&!item.editable))return;
    const existing=item&&configured(item);
    const ticket=screen(existing?'编辑部门预算':'新增部门预算',`
      <form id="bdForm" autocomplete="off">
        <div class="bdLine bdEditHead"><strong>${data.month} · 上海时间</strong>
          ${btn('Copy','带入上月预算','simple')}</div>
        ${restored?`<div class="bdRecovered"><b>已带入上次提交的草稿，尚未保存</b>
          ${existing?`<p>下列为刚读取的当前预算，请对照输入框核对差异。</p><div class="bdLimits">${limits(item)}</div>`:'<p>当前尚未设置预算。</p>'}
        </div>`:''}
        <label>部门标识<input name="department" list="bdDepartments" placeholder="选择已有部门或输入完整标识"
          maxlength="100" autocapitalize="none" spellcheck="false"
          value="${esc(draft?.department)}" ${item?'readonly':''} required>
        </label>
        <datalist id="bdDepartments">${data.items.filter(r=>r.editable&&!configured(r)).map(r=>option(r.department,nameOf(r))).join('')}</datalist>
        <p id="bdCopyStatus" role="status">上月预算可带入草稿，确认后才会保存。各月单独设置。</p>
        <button type="button" id="bdUndoCopy" hidden>撤销带入，恢复原草稿</button>
        <div class="bdEditGrid">
          <label>月费用限额 · 美元<input name="limitUsd" inputmode="decimal" placeholder="留空则不设置" value="${esc(draft?.limitUsd)}"></label>
          <label>月 Token 限额<input name="limitTokens" inputmode="numeric" placeholder="留空则不设置" value="${esc(draft?.limitTokens)}"></label>
        </div>
        <p>至少填写一项。美元最多 6 位小数，Token 请填正整数。</p>
        <label>预警线 · %<input name="warningPct" inputmode="numeric" required value="${esc(draft?.warningPct??80)}"></label>
        <p>填入 1 至 99 的整数。任一限额达到此比例时提醒，达到 100% 后任务仍可执行。</p>
      </form>`,back()+(existing?btn('Remove','删除预算','bdDanger'):'')+
      '<button id="bdNext" type="submit" form="bdForm" class="primary">预览变更</button>');
    const form=get('Form'),f=form.elements;
    let beforeCopy=null;
    const restoreCopy=get('UndoCopy');
    restoreCopy.onclick=()=>{
      if(!valid(ticket)||!beforeCopy||form.inert||beforeCopy.department!==f.department.value)return;
      for(const key of limitFields)f[key].value=beforeCopy[key];
      beforeCopy=null;restoreCopy.hidden=true;error.textContent='';
      get('CopyStatus').textContent='已恢复带入前的草稿，尚未保存。';
    };
    const previous=shift(data.month,-1);
    get('Copy').disabled=!monthPattern.test(previous);
    const department=()=>{
      const name=f.department.value;
      if(!name||name.length>100||name!==name.trim()||!name.isWellFormed()||/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name)){
        fail('部门名称须为 1 至 100 个字符，请移除控制字符和首尾空格。');
        return;
      }
      if(token&&name.includes(token)){fail('请移除部门标识中的凭据。');return;}
      if(!item&&!data.items.some(row=>row.department===name)){
        try{checkedDepartmentInput(name);}catch(err){fail(err.message);return;}
      }
      return name;
    };
    form.oninput=()=>{error.textContent='';};
    f.department.oninput=()=>{
      beforeCopy=null;restoreCopy.hidden=true;
      get('CopyStatus').textContent='请核对部门与额度。更换部门会保留已填入的数值。';
    };
    on('Copy',async()=>{
      const name=department();
      if(!name||form.inert)return;
      error.textContent='';
      form.inert=get('Next').disabled=true;
      if(existing)get('Remove').disabled=true;
      const status=get('CopyStatus');
      status.textContent='正在读取 '+previous+' 的预算…';
      try{
        const source=await request('budgets?month='+previous);
        if(!valid(ticket))return;
        if(source?.month!==previous||source.zone!==data.zone||name!==f.department.value)throw Error();
        const row=source.items.find(r=>r.department===name&&configured(r));
        if(!row){status.textContent='该部门上月未设置预算，草稿未更改。';return;}
        const snapshot=Object.fromEntries(new FormData(form));
        if(limitFields.some(k=>snapshot[k]!==String(row[k]??''))){
          beforeCopy=snapshot;
          restoreCopy.hidden=false;
        }
        f.limitUsd.value=row.limitUsd??'';
        f.limitTokens.value=row.limitTokens??'';
        f.warningPct.value=row.warningPct;
        status.textContent='已带入 '+previous+' 的额度与预警线，请核对后保存。';
      }catch(e){if(valid(ticket))status.textContent='未能读取上月预算，请重试。草稿未更改。';}
      finally{
        if(valid(ticket)){
          form.inert=get('Next').disabled=false;
          if(existing)get('Remove').disabled=false;
        }
      }
    });
    on('Remove',()=>review(item,{action:'remove',month:data.month,department:item.department,revision:item.revision},
      Object.fromEntries(new FormData(form))));
    form.onsubmit=e=>{
      e.preventDefault();
      if(!valid(ticket)||form.inert)return;
      const name=department();
      if(!name)return;
      const target=data.items.find(r=>r.department===name);
      if(!item&&target&&configured(target))return fail('该部门本月已有预算。请返回列表，选择对应部门的「编辑」。');
      const amount=f.limitUsd.value.trim(),tokens=f.limitTokens.value.trim(),pct=f.warningPct.value.trim();
      if(!amount&&!tokens)return fail('请至少填写一项限额。');
      if(amount&&(!/^(?:\d+(?:\.\d{1,6})?|\.\d{1,6})$/.test(amount)||+amount<=0||+amount>1e9))
        return fail('美元限额须大于 0 且不超过 10 亿，最多 6 位小数。');
      if(tokens&&(!/^\d+$/.test(tokens)||+tokens<=0||!Number.isSafeInteger(+tokens)))
        return fail('Token 限额须为正整数，最大为 9,007,199,254,740,991。');
      if(!/^\d+$/.test(pct)||+pct<1||+pct>99)return fail('预警线须为 1 至 99 的整数。');
      const next={action:'set',month:data.month,department:name,revision:target?.revision??0,
        limitUsd:amount?+amount:null,limitTokens:tokens?+tokens:null,warningPct:+pct};
      if(target&&sameLimits(target,next))return fail('预算没有变化，请先修改额度或预警线。');
      review(item,next);
    };
  }

  function review(item,bodyData,draft=bodyData){
    const removing=bodyData.action==='remove',previous=item&&configured(item);
    const usage=data.items.find(row=>row.department===bodyData.department)?.usage;
    const projected={...bodyData,usage};
    const costs=bodyData.limitUsd!==null,counts=bodyData.limitTokens!==null;
    const usageNote=!usage?'当月清单中没有这个部门标识。保存只会登记预算，不会创建组织部门，请核对拼写。':
      (costs&&usage.costUsd==null||counts&&usage.tokens==null)?'部分执行未回传或未计价，实际用量可能更高。':'';
    const ticket=screen(removing?'核对删除预算':'核对预算变更',`
      <div id="bdReview">
        ${identity(bodyData.department)}
        ${data.month!==data.currentMonth?`<p class="bdGap">当前选择${data.month<data.currentMonth?'历史':'未来'}月份，保存不会修改本月预算。</p>`:''}
        ${previous?`<h3>当前预算 · 版本 ${item.revision}</h3><div class="bdLimits">${limits(item)}</div>`:''}
        ${removing?'<p class="bdWarning">将停止该部门当月的预算提醒。用量、月报和历史变更记录保留。</p>':
          `<h3>保存后</h3><div class="bdLimits bdNew">${limits(bodyData)}</div>
          ${usage?`<h3>按已知用量预览</h3><p>截至 ${esc(when(data.generatedAt))}（上海时间）</p>
            ${costs?meter(projected,true):''}${counts?meter(projected,false):''}`:''}
          ${usageNote?`<p class="bdGap">${usageNote}</p>`:''}
          <p>仅变更此部门在所选月份的提醒。超过限额仍可派单，不会中止执行中的任务。</p>`}
        <label class="tick"><input type="checkbox" id="bdConsent">我已核对月份、部门和${removing?'删除影响':'限额'}</label>
      </div>`,btn('EditBack','返回修改')+btn('Confirm',removing?'确认删除':'确认保存',removing?'bdRemove':'primary'));
    const consent=get('Consent'),commit=get('Confirm');
    commit.disabled=true;
    consent.onchange=()=>{commit.disabled=!consent.checked;};
    on('EditBack',()=>editBudget(item,draft));
    commit.onclick=async()=>{
      if(!admin||pending||!valid(ticket)||!consent.checked)return;
      pending=true;
      commit.disabled=get('Close').disabled=get('EditBack').disabled=consent.disabled=true;
      let result,problem;
      try{
        result=await request('budgets',{...bodyData,confirm:true});
        if(!result?.ok||result.revision!==bodyData.revision+1)throw Error();
      }catch(e){problem=e;}
      finally{pending=false;}
      if(!valid(ticket))return;
      get('Close').disabled=false;
      if(problem){
        const unknown=!problem.status||problem.status>=500;
        screen(unknown?'结果待核对':'预算未更改',`<div id="bdConflict">
          ${identity(bodyData.department)}
          <p>${unknown?'未收到确认，操作可能已生效。请读取最新预算，必要时查看变更历史。系统不会自动重复提交。':
            esc(problem.message)+'。请重新读取后核对。'}</p>
        </div>`,(removing?'':btn('Recover','对照草稿'))+btn('Reload','读取最新预算','primary'));
        on('Reload',()=>{search='';filter='all';list(bodyData.month);});
        on('Recover',()=>list(bodyData.month,'',bodyData));
        return;
      }
      filter='all';search='';size=12;
      list(bodyData.month,bodyData.department+(removing?' 的预算已删除。':' 的预算已保存。'));
      void refresh(false);
    };
  }
  list();
}
