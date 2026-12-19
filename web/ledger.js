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
function openLedger(budget){
  const parent=budget && document.querySelector('#budgetsDialog[open]');
  if(!pool || !canOperate() || (!parent && page!=='usage') || ledgerSession?.dialog.open)return;
  resetLedger();
  const admin=isAdmin(),owner=pool.user.id;
  const dialog=document.createElement('dialog');
  dialog.id='ledgerDialog';
  dialog.setAttribute('aria-labelledby','lgTitle');
  dialog.innerHTML=`
    <div class="dialogHead">
      <div class="lgHeading"><span>${icon('usage')}</span><div>
        <h2 id="lgTitle" tabindex="-1">用量月报</h2>
        <p>${pool.demo?'模拟环境 · 仅作演示':'按领取时的部门与单价估算 · 美元'}</p>
      </div></div>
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
  const session=ledgerSession={dialog,release};
  let generation=0,download;
  const active=()=>ledgerSession===session && dialog.open && pool?.user.id===owner && admin===isAdmin() && canOperate() &&
    (parent?parent.open:page==='usage');
  const valid=t=>active() && generation===t;
  function release(){
    generation++;
    if(download)URL.revokeObjectURL(download);
    dialog.replaceChildren();
  }
  function screen(html,actions=''){
    error.textContent=get('#lgStatus').textContent='';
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


  const groups={department:'部门',node:'设备',agent:'智能体',model:'模型',source:'任务来源'};
  const nextGroups=['department','agent','node','model','source'];
  const sourceNames={manual:'手动派单',schedule:'定时派单',trial:'验收试单',app:'应用接入',workflow:'工作流',integration:'外部集成',other:'其他'};
  const qualities={all:'全部',unpriced:'未计价',unreported:'未回传',legacy:'旧记录'};
  const defaultZone='Asia/Shanghai';
  const defaults=()=>({month:localMonth(defaultZone),zone:defaultZone,group:'department',quality:'all',filters:{},page:1});
  const keyName=(dimension,key)=>key==null || key===''?'未记录'+groups[dimension]:
    dimension==='source'?(sourceNames[key]||key):key;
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
  function controls(q,s){
    const tabs=Object.entries(groups).map(([id,label])=>`<button type="button" data-lg-group="${id}" aria-pressed="${id===q.group}">${label}</button>`).join('');
    const quality=Object.entries(qualities).map(([id,label])=>{
      const count=id!=='all' && (q.quality==='all'||q.quality===id)?s[id]:null;
      return `<button type="button" data-lg-quality="${id}" aria-pressed="${id===q.quality}">${label}${count==null?'':`<b>${number(count)}</b>`}</button>`;
    }).join('');
    const filters=Object.entries(q.filters).map(([key,value])=>`<button type="button" data-lg-remove="${key}"
      aria-label="取消${groups[key]}筛选 ${esc(keyName(key,value))}">${groups[key]} · ${esc(keyName(key,value))}${icon('x')}</button>`).join('');
    return `<div class="lgChecks" role="group" aria-label="核对记录">${quality}</div>
      <div class="lgRow lgOptions"><div role="group" aria-label="汇总方式" class="lgTabs">${tabs}</div>
        <span>${filters?'点击筛选项可移除':'选择一行查看构成'}</span></div>
      ${filters?`<div class="lgFilters">${filters}${btn('Clear','清空筛选','simple')}</div>`:''}`;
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
  function footer(data){
    const total=data.total,pages=Math.ceil(total/20);
    const pagination=pages>1?`<div class="lgPager">
      ${btn('Prev','上一页','',data.page<=1)}第 ${data.page} / ${pages} 页${btn('Next','下一页','',data.page>=pages)}
    </div>`:'';
    const exporting=admin && total>0?`<div class="lgExport">
      <span>${total>5000?'超过 5,000 组，请缩小范围':'导出匹配的 '+number(total)+' 组 · 记录审计'}</span>
      ${total<=5000?btn('CSV','导出 CSV')+btn('JSON','导出 JSON'):''}
    </div>`:'';
    return pagination+exporting;
  }


  async function read(q){
    if(!active())return;
    const ticket=screen('<p class="lgEmpty" role="status">正在读取月报…</p>');
    let data;
    try{
      data=await request('ledger?'+params(q));
      if(!data?.summary || !Array.isArray(data.items))throw Error();
    }catch(e){
      if(!valid(ticket))return;
      screen(period(q),btn('Retry','重试读取','primary'));
      bindPeriod(q);
      fail(e.status?e.message:'暂时无法连接控制端，请检查网络后再试。');
      on('Retry',()=>read(q));
      return;
    }
    if(!valid(ticket))return;
    const pages=Math.max(1,Math.ceil(data.total/20));
    if(q.page>pages)return read({...q,page:pages});
    const generated=new Date(data.generatedAt).toLocaleString('zh-CN',{timeZone:q.zone,hour12:false});
    const current=screen(period(q)+`
      <div id="lgReport">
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
    on('Prev',()=>change({page:data.page-1}));
    on('Next',()=>change({page:data.page+1}));
    for(const b of dialog.querySelectorAll('[data-lg-group]'))b.onclick=()=>change({group:b.dataset.lgGroup});
    for(const b of dialog.querySelectorAll('[data-lg-quality]'))b.onclick=()=>change({quality:b.dataset.lgQuality});
    for(const b of dialog.querySelectorAll('[data-lg-remove]'))b.onclick=()=>{
      const filters={...q.filters};
      delete filters[b.dataset.lgRemove];
      change({filters});
    };
    for(const b of dialog.querySelectorAll('[data-lg-item]'))b.onclick=()=>{
      const filters={...q.filters,[q.group]:data.items[Number(b.dataset.lgItem)].key??''};
      const group=nextGroups.find(k=>!Object.hasOwn(filters,k))||q.group;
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
      if(typeof file?.content!=='string' || typeof file.filename!=='string')throw Error();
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
  read(parent?{...defaults(),month:budget.month,group:'agent',filters:{department:budget.department??''}}:defaults());
}
