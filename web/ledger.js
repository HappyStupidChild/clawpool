'use strict';

// Keep month-specific data and downloads inside the current console session.
// Background refreshes of the lifetime totals never alter this report.
let ledgerSession=null;
function resetLedger(){
  const current=ledgerSession;
  if(!current)return;
  ledgerSession=null;
  current.release();
  current.dialog.close();
  current.dialog.remove();
}
function openLedger(budget,scope){
  const origin=page;
  const parent=budget && document.querySelector('#budgetsDialog[open]');
  if(!pool || !canOperate() || document.hidden || ledgerSession?.dialog.open)return;
  if(scope){
    if(!isAdmin() || page!=='apps' || !appById(scope.app))return;
    if(scope.capability && !appById(scope.app).capabilities.some(c=>scope.app+'/'+c.id===scope.capability))return;
  }else if(!parent && !['models','usage'].includes(page))return;
  if(!$('#warning').hidden)return toast('连接恢复后再读取月报。');
  resetLedger();
  const admin=isAdmin(),owner=pool.user.id,token=activeToken;
  const dialog=document.createElement('dialog');
  dialog.id='ledgerDialog';
  dialog.setAttribute('aria-labelledby','lgTitle');
  dialog.innerHTML=`
    <div class="dialogHead">
      <div class="lgHeading"><span>${icon('usage')}</span><div>
        <h2 id="lgTitle" tabindex="-1">用量月报</h2>
        <p>${pool.demo?'模拟环境 · 仅作演示':'按领取时的部门与单价估算 · 美元'}</p>
      </div></div>
      <button type="button" class="simple" id="lgBack" hidden>${icon('next')}返回月报</button>
      <button type="button" class="simple" id="lgClose" aria-label="关闭用量月报">${icon('x')}</button>
    </div>
    <p id="lgError" role="alert" tabindex="-1"></p>
    <p id="lgStatus" role="status"></p>
    <div class="lgBody" role="region" tabindex="0" aria-labelledby="lgTitle"></div>
    <div class="lgFoot"></div>`;
  document.body.append(dialog);
  const get=s=>dialog.querySelector(s),error=get('#lgError'),body=get('.lgBody'),foot=get('.lgFoot');
  const btn=(id,text,cls='',disabled=false)=>`<button type="button" id="lg${id}" class="${cls}" ${disabled?'disabled':''}>${text}</button>`;
  const on=(key,fn)=>{const b=get('#lg'+key);if(b)b.onclick=fn;};
  const events=new AbortController();
  const session=ledgerSession={dialog,release,offline:resetLedger};
  let generation=0,download;
  const active=()=>ledgerSession===session && dialog.open && pool?.user.id===owner && admin===isAdmin() && canOperate() &&
    token===activeToken && token===sessionStorage.getItem(tokenKey) &&
    (parent?parent.open:page===(scope?'apps':origin));
  const valid=t=>active() && generation===t;
  function release(){
    generation++;
    events.abort();
    if(selected?.fromLedger===session)clearScopedDetail();
    else resetAttempts();
    if(download)URL.revokeObjectURL(download);
    dialog.replaceChildren();
  }
  function screen(html,actions='',back=null){
    error.textContent=get('#lgStatus').textContent='';
    get('#lgTitle').textContent=back?'执行明细':'用量月报';
    get('#lgBack').hidden=!back;
    on('Back',back);
    body.innerHTML=html;
    foot.hidden=false;
    foot.innerHTML=actions;
    body.scrollTop=0;
    get('#lgTitle').focus({preventScroll:true});
    return ++generation;
  }
  function fail(msg){
    error.textContent=msg;
    error.focus({preventScroll:true});
  }
  on('Close',resetLedger);
  window.addEventListener('offline',resetLedger,{signal:events.signal});
  window.addEventListener('pagehide',resetLedger,{signal:events.signal});
  window.addEventListener('storage',event=>{
    if(!event.key || event.key===tokenKey)resetLedger();
  },{signal:events.signal});
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden)resetLedger();
  },{signal:events.signal});
  dialog.onclose=()=>{if(ledgerSession===session)resetLedger();};
  dialog.showModal();

  const number=n=>n==null?'—':n.toLocaleString('zh-CN');
  const money=n=>n==null?'待核算':n>0 && n<0.000001?'小于 $0.000001':
    '$'+n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:6});
  const local=Intl.DateTimeFormat().resolvedOptions().timeZone;
  const zones=[...new Set([local,'Asia/Shanghai','Asia/Hong_Kong','Asia/Tokyo','Asia/Singapore',
    'UTC','Europe/London','America/New_York','America/Los_Angeles',...(Intl.supportedValuesOf?.('timeZone')||[])])];
  function localMonth(zone){
    const parts=new Intl.DateTimeFormat('en-US',{year:'numeric',month:'2-digit',timeZone:zone}).formatToParts(pool.now);
    return parts.find(x=>x.type==='year').value+'-'+parts.find(x=>x.type==='month').value;
  }


  const groups={department:'部门',node:'设备',agent:'智能体',model:'模型',source:'任务来源',app:'应用',capability:'能力'};
  const nextGroups=['department','agent','node','model','source','app','capability'];
  const sourceNames={manual:'手动派单',schedule:'定时派单',trial:'验收试单',app:'应用接入',workflow:'工作流',integration:'外部集成',other:'其他'};
  const qualities={all:'全部',unpriced:'未计价',unreported:'未回传',legacy:'旧记录'};
  const defaultZone='Asia/Shanghai';
  const defaults=()=>({month:localMonth(defaultZone),zone:defaultZone,group:'department',quality:'all',filters:{},page:1});
  // The scheduler can canonicalize a legacy IANA spelling. Match canonical
  // names, never just the current UTC offset (which can differ in another month).
  function sameZone(a,b){
    if(a===b)return true;
    if(typeof a!=='string'||typeof b!=='string')return false;
    try{
      const canonical=timeZone=>new Intl.DateTimeFormat('en-US',{timeZone}).resolvedOptions().timeZone;
      return canonical(a)===canonical(b);
    }catch{return false;}
  }
  function matchesPage(data,q,page){
    return data?.month===q.month&&sameZone(data.zone,q.zone)&&data.group===q.group&&data.page===page&&
      Number.isSafeInteger(data.generatedAt)&&Number.isSafeInteger(data.total)&&data.total>=0&&
      Array.isArray(data.items)&&data.items.length===Math.min(20,Math.max(0,data.total-20*(page-1)));
  }
  function matchesTotals(row,quality){
    if(!row||!['reported','succeeded','failed','uncertain','unreported','priced','unpriced','legacy'].every(k=>
      Number.isSafeInteger(row[k])&&row[k]>=0))return false;
    return row.succeeded+row.failed+row.uncertain===row.reported&&row.priced+row.unpriced===row.reported&&
      row.legacy<=row.unpriced&&['tokens','knownTokens'].every(k=>row[k]===null||Number.isSafeInteger(row[k])&&row[k]>=0)&&
      ['costUsd','knownCostUsd'].every(k=>row[k]===null||Number.isFinite(row[k])&&row[k]>=0)&&
      (quality==='all'||row[quality]===row.reported+row.unreported);
  }
  function matchesGroups(data,q){
    return matchesTotals(data.summary,q.quality)&&new Set(data.items.map(row=>row.key)).size===data.items.length&&
      data.items.every(row=>(row.key===null||typeof row.key==='string')&&matchesTotals(row,q.quality)&&
        (!Object.hasOwn(q.filters,q.group)||(row.key??'')===q.filters[q.group]));
  }
  function keyName(dimension,key){
    if(key==null || key==='')return ['app','capability'].includes(dimension)?
      '无'+groups[dimension]+'归属':'未记录'+groups[dimension];
    return dimension==='source'?(sourceNames[key]||key):key;
  }
  const params=(q,page=true)=>{
    const result=new URLSearchParams({month:q.month,zone:q.zone,group:q.group,...q.filters});
    if(q.quality!=='all')result.set('quality',q.quality);
    if(page)result.set('page',q.page);
    return result;
  };
  const config=`<p>在控制端 <code>ops/server.env</code> 设置 <code>AGENT_DEPARTMENTS</code> 或 <code>NODE_AGENT_DEPARTMENTS</code>。
    ${admin?'在「用量统计 → 模型单价」核对价格。':'请联系管理员核对模型单价。'}请确保 Worker 回传模型及用量明细。</p>`;
  const help=`<details class="lgHelp">
    <summary>统计口径与配置方法</summary>
    <p>每次执行独立计数。月报按所选时区的回传时间统计，采用领取时的部门与单价。部门优先取员工授权部门，其次是设备与智能体组合、智能体配置和设备所属部门。</p>
    <p>能力按「应用 ID / 能力 ID」区分。没有对应应用记录的执行归入「无应用归属」和「无能力归属」。申请后尚未执行的任务不产生月报记录。</p>
    <p>未计价表示已有回传，但缺少模型、单价或完整用量明细。旧记录缺少领取时的计价信息，已计入未计价。已知 Token 可含未计价记录。</p>
    <p>未回传单独按执行结束月份列出。补传后从原月份未回传移除，按收到补传的月份入账。补传不改写原执行结果。</p>
    <p>蓝条为本组在当前筛选中的执行次数占比，包含未回传次数。费用仅供估算，请与供应商账单核对。累计表按现行设置重算，搜索不会影响月报。</p>
    ${admin?'<p>导出时将重新查询所有匹配分组，包含其他分页，最多 5,000 组。每次导出均记录审计。</p>':''}
    ${config}
  </details>`;
  function period(q){
    return `<form id="lgPeriod" autocomplete="off">
      <div class="lgMonth">
        <button type="button" id="lgEarlier" aria-label="上个月">${icon('next')}</button>
        <input aria-label="月份" name="month" type="month" min="2000-01" max="2099-12" required pattern="20[0-9]{2}-[0-9]{2}" maxlength="7" placeholder="YYYY-MM" value="${esc(q.month)}">
        <button type="button" id="lgLater" aria-label="下个月">${icon('next')}</button>
      </div>
      <select name="zone" aria-label="时区">${zones.map(z=>option(z,z===local?z+' · 本地':z)).join('')}</select>
      <button id="lgQuery" class="primary" type="submit">${icon('refresh')}查询</button>
      ${btn('Reset','重置','simple')}
    </form>
    <p hidden id="lgChanged" role="status">月份或时区已修改，请查询后查看和导出最新范围。</p>`;
  }
  const cost=s=>s.costUsd!=null?money(s.costUsd):!s.priced?'待核算':
    s.knownCostUsd==null?'超出精度':money(s.knownCostUsd);
  const tokens=s=>s.tokens!=null?number(s.tokens):!s.reported?'未回传':
    s.knownTokens==null?'超出精度':s.knownTokens===0?'待核对':number(s.knownTokens);
  const partial=s=>s.costUsd==null && s.priced>0;
  function summary(s){
    if(!s.reported && !s.unreported)return '';
    const amount=s.costUsd!=null?'完整预估费用':partial(s)?'已估部分':'预估费用';
    const tokenNote=s.tokens!=null?'已包含上报的缓存用量':s.knownTokens==null?'总量超出安全精度':
      s.unreported && !s.reported?'等待用量回传':'部分用量缺失';
    return `<div class="lgSummary">
      <div class="lgTotal">
        <span>${amount} · USD</span>
        <b class="lgAmount">${cost(s)}</b>
        <small>已计价 ${number(s.priced)} 次${s.costUsd==null?' · 金额不完整':''}</small>
      </div>
      <div><span>${s.tokens==null?'已知 Token':'总 Token'}</span><b>${tokens(s)}</b>
        <small>${tokenNote}</small></div>
      <div><span>已回传次数</span><b>${number(s.reported)}</b>
        <small>成功 ${number(s.succeeded)} · 失败 ${number(s.failed)} · 不明 ${number(s.uncertain)}</small></div>
    </div>`;
  }
  function filters(q){
    const changed=Object.entries(initial.filters).some(([k,v])=>q.filters[k]!==v)||
      parent&&(initial.month!==q.month||!sameZone(initial.zone,q.zone));
    const original=parent?'预算所选的部门、月份或时区':scope?.capability?'原应用或能力':'原应用';
    const note=changed?`<div class="lgAllScope" role="status"><span>已更改${original}范围，汇总与导出均按当前筛选计算。</span>
      ${btn('RestoreScope',parent?'回到预算月报':'回到原应用月报')}</div>`:'';
    const tags=Object.entries(q.filters).map(([key,value])=>{
      const label=esc(keyName(key,value));
      const extra=key==='app' && Object.hasOwn(q.filters,'capability')?'及所选能力':'';
      return `<button type="button" data-lg-remove="${key}" aria-label="取消${groups[key]}筛选 ${label}${extra}">
        <span>${groups[key]} · ${label}</span>${icon('x')}</button>`;
    }).join('');
    return note+(tags?`<div class="lgFilters">${tags}${btn('Clear','清空筛选','simple')}</div>`:'');
  }
  function controls(q,s){
    const tabs=Object.entries(groups).map(([id,label])=>`<button type="button" data-lg-group="${id}" aria-pressed="${id===q.group}">${label}</button>`).join('');
    const quality=Object.entries(qualities).map(([id,label])=>{
      const count=id!=='all' && (q.quality==='all'||q.quality===id)?s[id]:null;
      return `<button type="button" data-lg-quality="${id}" aria-pressed="${id===q.quality}">${label}${count==null?'':`<b>${number(count)}</b>`}</button>`;
    }).join('');
    return `<div class="lgChecks" role="group" aria-label="核对记录">${quality}</div>
      ${q.group==='agent'&&!Object.hasOwn(q.filters,'node')?'<p class="lgShared">智能体按 ID 汇总，同一 ID 在多台设备的用量会合并。选择智能体后按设备查看明细。</p>':''}
      <div class="lgRow lgOptions"><div role="group" aria-label="汇总方式" class="lgTabs">${tabs}</div>
        <span>${Object.hasOwn(q.filters,q.group)?'切换分组查看构成':'选择一行查看构成'}</span>
        ${s.reported+s.unreported?btn('Entries',icon('jobs')+'执行明细'):''}
      </div>`;
  }
  function results(q,data){
    const {summary:s,items}=data;
    if(!items.length){
      const filtered=q.quality!=='all' || Object.keys(q.filters).length;
      return `<div class="lgEmpty">${icon('usage')}
        <h3>${filtered?'没有符合筛选条件的记录':'本月暂无执行记录'}</h3>
        <p>${filtered?'可切换核对范围或清空筛选。':'请选择其他月份，或等待任务执行后再查询。'}</p>
        ${filtered?btn('Unfilter','查看本月全部记录'):config}</div>`;
    }
    const denominator=s.reported+s.unreported;
    return `<div class="lgTable">
      <div class="lgColumns">
        <span>${groups[q.group]} · ${number(data.total)} 组</span>
        <span>已回传</span><span>未回传</span><span>未计价</span><span>已知 Token</span><span>估算金额 · USD</span>
      </div>
      ${items.map((item,i)=>{
        const label=keyName(q.group,item.key),canSelect=!Object.hasOwn(q.filters,q.group);
        const badge=item.legacy?`<small>旧记录 ${number(item.legacy)} 次</small>`:'';
        const tag=canSelect?'button':'div';
        const value=item.reported+item.unreported;
        return `<${tag} ${canSelect?`type="button" data-lg-item="${i}"`:''} class="lgItem">
          <span class="lgKey"><strong>${esc(label)}</strong>${badge}
            <progress value="${value}" max="${denominator}" aria-label="占已回传和未回传次数的比例"></progress></span>
          <span><small>已回传</small>${number(item.reported)}</span>
          <span class="${item.unreported?'lgAlert':''}"><small>未回传</small>${number(item.unreported)}</span>
          <span class="${item.unpriced?'lgAlert':''}"><small>未计价</small>${number(item.unpriced)}</span>
          <span class="lgTokens"><small>已知 Token</small>${tokens(item)}</span>
          <span class="lgPrice"><small>估算金额 · USD</small><strong>${cost(item)}</strong>${partial(item)?'<em>部分</em>':''}</span>
          ${canSelect?icon('next'):''}
        </${tag}>`;
      }).join('')}
    </div>`;
  }
  function footer(data,entries=false){
    const total=data.total,pages=Math.ceil(total/20);
    const pagination=pages>1?`<div class="lgPager">
      ${btn('Prev','上一页','',data.page<=1)}第 ${data.page} / ${pages} 页${btn('Next','下一页','',data.page>=pages)}
    </div>`:'';
    const exporting=admin && !entries && total>0?`<div class="lgExport">
      <span>${total>5000?'超过 5,000 组，请缩小范围':'导出匹配的 '+number(total)+' 组 · 记录审计'}</span>
      ${total<=5000?btn('CSV','导出 CSV')+btn('JSON','导出 JSON'):''}
    </div>`:'';
    return pagination+exporting;
  }


  const outcomes={succeeded:'成功',failed:'失败',uncertain:'结果不明',unreported:'未回传'};
  const prices={priced:'已计价',missing_rate:'缺少单价',incomplete_usage:'用量不完整',
    legacy:'缺少领取快照',overflow:'超出计价精度',unreported:'等待用量回传'};
  const tokenFields={inputTokens:'输入',outputTokens:'输出',cacheReadTokens:'读取缓存',cacheWriteTokens:'写入缓存'};
  function entryMatches(row,q){
    const count=n=>n===null || Number.isSafeInteger(n)&&n>=0;
    return row && typeof row.jobId==='string' && executionId(row.jobId) &&
      Number.isSafeInteger(row.attempt) && row.attempt>0 && Number.isFinite(row.at) &&
      Object.hasOwn(outcomes,row.outcome) && Object.hasOwn(prices,row.pricing) &&
      (row.pricing==='unreported')===(row.outcome==='unreported') &&
      (q.quality==='all' || q.quality==='unpriced' && row.outcome!=='unreported' && row.costUsd===null ||
        row.pricing===q.quality) &&
      (row.pricing==='priced'?Number.isFinite(row.costUsd)&&row.costUsd>=0:row.costUsd===null) &&
      count(row.tokens) && Object.keys(tokenFields).every(k=>count(row[k])) &&
      Object.entries(q.filters).every(([key,value])=>(row[key]??'')===value);
  }
  function entryRow(row,time){
    const stamp=row.outcome==='unreported'?'结束':'回传';
    const title=row.capability || keyName('source',row.source);
    const agent=keyName('agent',row.agent),node=keyName('node',row.node);
    const price=prices[row.pricing];
    const facts=[['部门',keyName('department',row.department)],['任务来源',keyName('source',row.source)],
      ['应用',keyName('app',row.app)],['能力',keyName('capability',row.capability)],
      ['设备',node],['执行智能体',agent],['模型',keyName('model',row.model)],['计价状态',price]];
    return `<details class="lgEntry" data-job="${esc(row.jobId)}" data-attempt="${row.attempt}">
      <summary>
        <span class="lgWhen">${stamp} · ${esc(time.format(row.at))}<small>第 ${row.attempt} 次执行</small></span>
        <span class="lgWho"><strong>${esc(title)}</strong><small>${esc(node)} · ${esc(agent)}</small></span>
        <span class="lgOutcome" data-state="${row.outcome}">${outcomes[row.outcome]}</span>
        <span class="lgUsage">${number(row.tokens)} Token</span>
        <span class="lgCharge" data-pricing="${row.pricing}">${row.costUsd===null?price:money(row.costUsd)}</span>
        ${icon('next')}
      </summary>
      <div class="lgExtra">
        <div class="lgJob">
          <span>任务 ID</span><code class="lgJobId">${esc(row.jobId)}</code>
          <button type="button" class="lgTrace">${icon('flow')}本次轨迹</button>
          <button type="button" class="lgCopy simple">${icon('copy')}复制任务 ID</button>
        </div>
        <dl>${facts.map(([k,v])=>`<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
        <div class="lgBreakdown">${Object.entries(tokenFields).map(([k,label])=>
          `<div><span>${label} Token</span><strong>${number(row[k])}</strong></div>`).join('')}</div>
      </div>
    </details>`;
  }
  async function copyId(button,ticket){
    const label=button.parentElement.querySelector('.lgJobId');
    const status=get('#lgStatus');
    if(!valid(ticket) || !label?.isConnected || document.hidden)return;
    try{
      await navigator.clipboard.writeText(label.textContent);
      if(valid(ticket))status.textContent='已复制任务 ID。';
    }catch{
      if(!valid(ticket))return;
      const range=document.createRange(),selection=window.getSelection();
      range.selectNodeContents(label);
      selection.removeAllRanges();
      selection.addRange(range);
      status.textContent='已选中任务 ID，请手动复制。';
    }
  }
  // Keep the originating report's page independent from the entries pager.
  // Each read (including Back) uses the latest ledger, so a late report can
  // change the number of entries or even remove the current page.
  async function readEntries(q,page){
    if(!active())return;
    const context=Object.entries(q.filters).map(([k,v])=>groups[k]+' · '+keyName(k,v));
    const show=(html,actions,total)=>screen(`<div class="lgRow lgDetailHeader">
        ${total==null?'':`<h3>共 ${number(total)} 次执行</h3>`}
        <span>${esc(q.month)} · ${esc(q.zone)}</span>
      </div>
      <div class="lgScope"><span>${q.quality==='all'?'全部记录':qualities[q.quality]}</span>
        ${context.length?context.map(s=>`<span>${esc(s)}</span>`).join(''):'<span>所有来源</span>'}</div>
      ${html}`,actions,()=>read(q));
    const ticket=show('<p class="lgEmpty" role="status">正在读取执行明细…</p>');
    let data;
    try{
      data=await request('ledger/entries?'+params({...q,page}));
      if(!matchesPage(data,q,page) ||
        new Set(data.items.map(row=>row.jobId+'/'+row.attempt)).size!==data.items.length ||
        !data.items.every(item=>entryMatches(item,q)))throw Error();
    }catch(e){
      if(!valid(ticket))return;
      show('',btn('Retry','重试读取','primary'));
      on('Retry',()=>readEntries(q,page));
      return fail(e.status?e.message:'未能读取有效的执行明细，请重新查询。');
    }
    if(!valid(ticket))return;
    const pages=Math.max(1,Math.ceil(data.total/20));
    if(page>pages)return readEntries(q,pages);
    const time=new Intl.DateTimeFormat('zh-CN',{timeZone:q.zone,month:'2-digit',day:'2-digit',
      hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
    const current=show(`<section id="lgDetails">
      ${data.total?`<div class="lgList">${data.items.map(row=>entryRow(row,time)).join('')}</div>`:
        '<p class="lgEmpty">当前筛选下暂无执行记录，请返回月报重新核对。</p>'}
      <div class="lgNote"><p>每次执行单独列出，按回传或结束时间倒序。补传后按收到月份计入。横线表示没有对应的用量数据。</p></div>
    </section>`,footer(data,true),data.total);
    on('Prev',()=>readEntries(q,page-1));
    on('Next',()=>readEntries(q,page+1));
    for(const b of body.querySelectorAll('.lgCopy'))b.onclick=()=>copyId(b,current);
    body.querySelectorAll('.lgTrace').forEach((button,i)=>{
      const {jobId,attempt}=data.items[i];
      button.onclick=()=>{
        if(!valid(current)||document.hidden)return;
        button.focus({preventScroll:true});
        openAttempts(jobId,attempt,session);
      };
    });
  }

  async function read(q){
    if(!active())return;
    const ticket=screen('<p class="lgEmpty" role="status">正在读取月报…</p>');
    let data;
    try{
      data=await request('ledger?'+params(q));
      if(!matchesPage(data,q,q.page)||!matchesGroups(data,q))throw Error();
    }catch(e){
      if(!valid(ticket))return;
      screen(period(q),btn('Retry','重试读取','primary'));
      bindPeriod(q);
      fail(e.status?e.message:'未能核对月报范围和数据，请检查连接后重新查询。');
      on('Retry',()=>read(q));
      return;
    }
    if(!valid(ticket))return;
    const pages=Math.max(1,Math.ceil(data.total/20));
    if(q.page>pages)return read({...q,page:pages});
    const generated=new Date(data.generatedAt).toLocaleString('zh-CN',{timeZone:q.zone,hour12:false});
    const current=screen(period(q)+`
      <div id="lgReport">
        ${filters(q)}
        ${summary(data.summary)}
        ${controls(q,data.summary)}
        ${results(q,data)}
        <div class="lgNote"><p>${esc(q.month)} · ${esc(q.zone)} · ${esc(generated)} 生成</p>
          <p>按回传月份估算。未回传按结束月份另计。旧记录已计入未计价。</p>
        </div>
        ${help}
      </div>`,footer(data));
    bindPeriod(q);
    const change=patch=>read({...q,page:1,...patch});
    const clear=()=>change({filters:{},quality:'all'});
    on('Clear',clear);on('Unfilter',clear);
    on('RestoreScope',()=>read(initial));
    on('Entries',()=>readEntries(q,1));
    on('Prev',()=>change({page:data.page-1}));
    on('Next',()=>change({page:data.page+1}));
    for(const b of dialog.querySelectorAll('[data-lg-group]'))b.onclick=()=>change({group:b.dataset.lgGroup});
    for(const b of dialog.querySelectorAll('[data-lg-quality]'))b.onclick=()=>change({quality:b.dataset.lgQuality});
    for(const b of dialog.querySelectorAll('[data-lg-remove]'))b.onclick=()=>{
      const filters={...q.filters};
      delete filters[b.dataset.lgRemove];
      if(b.dataset.lgRemove==='app')delete filters.capability;
      change({filters});
    };
    for(const b of dialog.querySelectorAll('[data-lg-item]'))b.onclick=()=>{
      const filters={...q.filters,[q.group]:data.items[Number(b.dataset.lgItem)].key??''};
      const preferred=q.group==='app' && filters.app?['capability','node']:
        q.group==='app' || q.group==='capability'?['node','agent','model']:
        q.group==='source' && filters.source==='app'?['app','capability']:[];
      const group=[...preferred,...nextGroups].find(k=>!Object.hasOwn(filters,k))||q.group;
      change({group,filters});
    };
    if(admin){
      on('CSV',()=>exportAll(q,'csv',current));
      on('JSON',()=>exportAll(q,'json',current));
    }
  }
  function bindPeriod(q){
    const form=get('#lgPeriod'),f=form.elements;
    f.zone.value=q.zone;
    const submit=offset=>{
      let month=f.month.value;
      if(!/^20\d\d-(0[1-9]|1[0-2])$/.test(month))return fail('请选择 2000-01 至 2099-12 之间的月份。');
      if(offset){
        const d=new Date(month+'-01T00:00:00Z');
        d.setUTCMonth(d.getUTCMonth()+offset);
        if(d.getUTCFullYear()<2000 || d.getUTCFullYear()>2099)return fail('月份超出可选范围。');
        month=d.toISOString().slice(0,7);
      }
      read({...q,month,zone:f.zone.value,page:1});
    };
    form.onsubmit=e=>{e.preventDefault();submit(0);};
    form.oninput=form.onchange=()=>{
      const dirty=f.month.value!==q.month || f.zone.value!==q.zone;
      error.textContent='';
      get('#lgChanged').hidden=!dirty;
      if(get('#lgReport'))get('#lgReport').hidden=dirty;
      foot.hidden=dirty;
      get('#lgStatus').textContent='';
    };
    on('Earlier',()=>submit(-1));
    on('Later',()=>submit(1));
    on('Reset',()=>read(defaults()));
  }
  async function exportAll(q,format,ticket){
    if(!valid(ticket) || !admin || foot.inert || foot.hidden)return;
    const status=get('#lgStatus');
    error.textContent='';
    status.textContent='正在重新查询全部匹配分组并记录导出审计…';
    foot.inert=get('#lgPeriod').inert=get('#lgReport').inert=true;
    try{
      const file=await request('ledger/export?'+params(q,false),{format});
      if(!valid(ticket))return;
      if(typeof file?.content!=='string'||!file.content||file.filename!=='ClawPool-'+q.month+'-'+q.group+'.'+format||
        file.mime!==(format==='json'?'application/json':'text/csv'))throw Error();
      if(format==='json'){
        const report=JSON.parse(file.content);
        const selection={...q.filters,...(q.quality==='all'?{}:{quality:q.quality})};
        if(report.month!==q.month||report.group!==q.group||!sameZone(report.zone,q.zone)||
          !report.filters||Object.keys(report.filters).length!==Object.keys(selection).length||
          !Object.entries(selection).every(([key,value])=>report.filters[key]===value)||
          !Array.isArray(report.items)||report.items.length!==report.total||!matchesGroups(report,q))throw Error();
      }
      if(download)URL.revokeObjectURL(download);
      const url=download=URL.createObjectURL(new Blob([file.content],{type:file.mime}));
      const link=document.createElement('a');
      link.href=url;
      link.download=file.filename;
      dialog.append(link);link.click();link.remove();
      setTimeout(()=>{if(download===url){URL.revokeObjectURL(url);download=null;}},2000);
      status.textContent='已请求下载 '+format.toUpperCase()+'。导出时已重新查询所有匹配分组。';
    }catch(e){
      if(!valid(ticket))return;
      status.textContent='';
      fail(e.status?e.message:'无法确认导出结果，请先核对下载项与审计记录。');
    }finally{
      if(valid(ticket))foot.inert=get('#lgPeriod').inert=get('#lgReport').inert=false;
    }
  }
  const initial=defaults();
  if(parent)Object.assign(initial,{month:budget.month,group:'agent',filters:{department:budget.department??''}});
  if(scope){
    initial.filters.app=scope.app;
    initial.group=scope.capability?'node':'capability';
    if(scope.capability)initial.filters.capability=scope.capability;
  }
  read(initial);
}
