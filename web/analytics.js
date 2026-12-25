'use strict';

function renderAnalytics(force=false){
  if(page!=='analytics'||!canOpen(page))return;
  const section=location.hash.split('/')[1],mode=['cost','staff'].includes(section)?section:'usage';
  const old=$('#axHome'),previous=old?.mine?.()?old.snapshot():null;
  if(previous?.mode===mode)return old.tick(force);
  const host=$('#content'),owner=pool.user.id,token=activeToken;
  const cost=mode==='cost',staff=mode==='staff';
  const viewsByMode={
    usage:['执行概况','按设备核对任务完成量、重试和耗时。','node','attempts','success'],
    cost:['费用与计价','按接单时的价格估算，保留未计价的记录。','department','cost','cost'],
    staff:['员工交付','按设备、智能体和档案区分，评价仅来自人工打分。','person','success','success']
  };
  const [title,note,group,sort,first]=viewsByMode[mode];
  const choices={node:'设备',agent:'智能体 ID',department:'部门',model:'模型',source:'来源'};
  const groups={node:'设备',person:'AI 员工',department:'部门',model:'模型',source:'来源'};
  const periods={'24h':'近 24 小时','7d':'近 7 天','30d':'近 30 天','90d':'近 90 天',custom:'自定义'};
  const labels={success:'成功交付',attempts:'结束次数',jobs:'涉及任务',rate:'执行成功率',mean:'平均执行',p95:'P95 耗时',
    tokens:'已知 Token',cost:'已估费用',retries:'重试执行',gaps:'计价缺口',score:'平均评分',ratings:'人工评价',time:'累计耗时',
    wait:'首次等待',priced:'已计价',failures:'执行失败',uncertain:'结果不明',devices:'涉及设备',people:'涉及员工'};
  const metrics=cost?['cost','tokens','priced','gaps']:staff?['success','rate','p95','score']:['jobs','success','rate','p95'];
  const chartKeys=['success','attempts','retries','cost','tokens','gaps','mean','wait','score'];
  const orders=['attempts','jobs','success','rate','retries','p95','time','cost','tokens','gaps','score'];
  const source={manual:'手动派单',workflow:'工作流',schedule:'定时计划',trial:'试单',app:'应用',integration:'平台集成',other:'其他'};
  const quality={all:'全部执行',retry:'重试执行',failed:'执行失败',uncertain:'结果不明',missing:'计价缺口',unrated:'可评价未评分'};
  const price={unreported:'未回传',missing_rate:'缺单价',incomplete_usage:'用量不完整',overflow:'超出计价范围',legacy:'无历史快照'};
  const states={succeeded:'成功',failed:'失败',uncertain:'结果不明'};
  const filter=previous?.query||{period:'7d',quality:'all'};
  const opts=obj=>Object.entries(obj).map(([k,v])=>option(k,v)).join('');
  const tz=Intl.DateTimeFormat().resolvedOptions().timeZone;
  const related=cost?'usage':staff?'staff':'load';
  const linkTitle=path=>esc(moduleNavigation.title(path));
  const guideLink=path=>path===related?`上方的「${linkTitle(path)}」`:`<a href="#${path}">${linkTitle(path)}</a>`;
  views.delete(host);
  host.innerHTML=`<div id="axHome">
    <div class="axLine"><div><h2>${title}</h2><p>${note}</p></div>
      <div class="axRow"><a href="#${related}">${linkTitle(related)}${icon('next')}</a>
        ${isAdmin()?'<button id="axCsv" disabled>导出 CSV</button>':''}</div></div>
    <form id="axFilters" autocomplete="off" class="axBox">
      <div class="axRow"><select aria-label="分析周期" id="axPeriod">${opts(periods)}</select>
        <select id="axNode" aria-label="设备"></select>
        <select id="axQuality" aria-label="执行范围">${opts(quality)}</select>
        <button id="axMore" type="button" aria-expanded="false">${icon('controls')}更多筛选</button>
        <button id="axClear" type="button">重置</button>
        <button type="submit" class="primary">应用筛选</button></div>
      <div id="axCustom" class="axGrid" hidden><label>开始时间<input type="datetime-local" id="axFrom"></label>
        <label>截止时间（不含）<input type="datetime-local" id="axUntil"></label></div>
      <div class="axGrid" id="axExtra" hidden>${['department','agent','model','source'].map(k=>`<label>${choices[k]}<select data-dim="${k}"></select></label>`).join('')}</div>
    </form>
    <p id="axWarning" role="status">正在核对执行记录…</p>
    <div id="axBoard" hidden>
      <div id="axWindow"></div><div id="axMetrics"></div>
      <div class="axGrid axPanels">
        <section class="axBox">
          <div class="axLine"><h3>变化趋势</h3><select id="axMetric" aria-label="趋势指标">${chartKeys.map(k=>option(k,labels[k])).join('')}</select></div>
          <div id="axChart"></div><div id="axTip" role="status"></div>
        </section>
        <section class="axBox" id="axInsights"></section>
      </div>
      <section class="axBox">
        <div class="axLine"><h3>分组对比</h3><div class="axRow">
          <select id="axGroup" aria-label="分组">${opts(groups)}</select>
          <select id="axSort" aria-label="从高到低排序">${orders.map(k=>option(k,labels[k]+' ↓')).join('')}</select></div></div>
        <div id="axRows"></div><div class="axLine" id="axPager"></div>
      </section>
      <details class="axBox" id="axGuide"><summary>如何理解这些数字</summary>
        <p>仅统计按结束时间落入区间的执行。排队中、运行中和未执行就取消的任务不计。当前负载和并发请查${guideLink('load')}。</p>
        <p>涉及任务按任务号去重。跨设备、跨组或跨时间段重试时，每组分别去重。成功交付按成功任务去重，执行成功率为成功交付数除以结束次数。每次重试单独计算执行耗时和费用。</p>
        <p>P95 表示至少 95% 的有效样本在此时长内结束。首次等待只统计首次领取前的等待，平均评分只统计已有评价的执行。上一期取紧邻的等长时间段。</p>
        <p>费用为已知美元估值，采用领取时的归属和单价。迟到用量可能更新历史，缺少费用和评分时显示「—」。${guideLink('usage')}可以按现行价重估，月报另按用量入账时间归集。</p>
      </details>
    </div>
    <dialog id="axDialog" aria-labelledby="axDetailTitle"><div class="axLine"><h2 id="axDetailTitle"></h2><button id="axClose" aria-label="关闭明细">${icon('x')}</button></div>
      <p id="axDetailState" role="status"></p><div id="axDetail"></div><div class="axLine" id="axDetailPager"></div></dialog>
  </div>`;
  const root=$('#axHome'),dialog=$('#axDialog'),board=$('#axBoard');
  root.mine=()=>root.isConnected&&page==='analytics'&&pool?.user?.id===owner&&canOpen(page)&&
    token===activeToken&&token===sessionStorage.getItem(tokenKey);
  const here=()=>root.mine()&&$('#axHome')===root;
  const num=n=>n.toLocaleString('zh-CN',{maximumFractionDigits:2});
  const stamp=at=>new Date(at).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
  const local=at=>new Date(at-new Date(at).getTimezoneOffset()*60000).toISOString().slice(0,16);
  const full=at=>local(at).replace('T',' ');
  const value=(key,n)=>{
    if(n==null)return '—';
    if(key==='rate')return num(n*100)+'%';
    if(key==='cost')return n>0&&n<.000001?'低于 $0.000001':'$'+n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:6});
    if(['mean','p95','time','wait'].includes(key))return n===0?'0 秒':ldTime(Math.round(n));
    if(key==='score')return num(n)+' / 5';
    return num(n);
  };
  const label=(k,v)=>v===null?'未记录'+choices[k]:k==='source'?source[v]||'其他':v;
  const optionsSeen=previous?.optionsSeen||{};
  const init=()=>({period:'7d',quality:'all',group,sort,page:1});
  let state={...init(),...filter},data,last=0,seq=0,pending=false,metric=first,focus=-1,dirty=false,detailScope,detailLabel,detailSeq=0;
  root.snapshot=()=>{
    const {group,sort,page,...query}=state;
    return {mode,query,optionsSeen};
  };
  const fields={node:$('#axNode'),...Object.fromEntries([...root.querySelectorAll('[data-dim]')].map(el=>[el.dataset.dim,el]))};
  function populate(){
    for(const [k,select] of Object.entries(fields)){
      const all=optionsSeen[k]??=new Set(k==='source'?Object.keys(source):[]);
      for(const v of data?.choices[k]||[])all.add(v);
      if(state[k]!=null)all.add(state[k]);
      select.innerHTML=option('','全部'+choices[k])+(['department','model','source'].includes(k)?option('missing',label(k,null)):'')+
        [...all].map(v=>option('v'+v,label(k,v))).join('');
      select.value=state[k]===undefined?'':state[k]===null?'missing':'v'+state[k];
    }
    $('#axPeriod').value=state.period;
    $('#axQuality').value=state.quality;
    $('#axCustom').hidden=state.period!=='custom';
    if(state.from)$('#axFrom').value=local(state.from);
    if(state.until)$('#axUntil').value=local(state.until);
    if(Object.keys(fields).some(k=>k!=='node'&&state[k]!==undefined))extra(true);
  }
  function extra(show){
    $('#axExtra').hidden=!show;
    $('#axMore').setAttribute('aria-expanded',String(show));
  }
  function summary(){
    const s=data.summary;
    const applied=Object.entries(data.filters).map(([k,v])=>choices[k]+' · '+label(k,v));
    if(state.quality!=='all')applied.push(quality[state.quality]);
    $('#axWindow').textContent=full(data.from)+' 至 '+full(data.until)+' · '+tz+(applied.length?' ｜ '+applied.join(' / '):'');
    $('#axMetrics').innerHTML=metrics.map(k=>{
      const prev=data.previous[k];
      return `<section class="axBox"><div class="axLine"><span>${labels[k]}${k==='cost'&&s.gaps&&s.priced?'（部分）':''}</span>${icon(({jobs:'jobs',success:'check',rate:'usage',p95:'clock',score:'people',cost:'usage',tokens:'events',priced:'check',gaps:'file'})[k])}</div>
        <strong>${value(k,s[k])}</strong><small>上期 ${value(k,prev)}${k==='cost'&&data.previous.gaps&&data.previous.priced?'（部分）':''}</small></section>`;
    }).join('');
    const info=cost?[['未回传',s.unreported],['缺单价',s.missingRate],['用量不全或溢出',s.incomplete],['无历史快照',s.legacy]]:
      staff?[['涉及员工',s.people],['人工评价',s.ratings],['平均执行',value('mean',s.mean)],['重试执行',s.retries]]:
      [['结束次数',s.attempts],['重试执行',s.retries],['执行失败',s.failures],['结果不明',s.uncertain]];
    $('#axInsights').innerHTML=`<h3>${cost?'计价缺口':staff?'评价与效率':'执行质量'}</h3>
      <div class="axFacts">${info.map(([k,v])=>`<div class="axLine"><span>${k}</span><b>${v}</b></div>`).join('')}</div>
      <div class="axLine"><small>${cost?'已计价 '+s.priced+' / '+s.attempts:staff?'人均交付 '+(s.people?num(s.success/s.people):'—'):'首次等待 '+value('wait',s.wait)}</small>
      <button data-ax="all" class="simple" ${s.attempts?'':'disabled'}>查看明细 ${icon('next')}</button></div>`;
  }
  function tip(i){
    const r=data.series[i];
    if(!r)return;
    focus=i;
    for(const b of root.querySelectorAll('[data-bin]'))b.setAttribute('aria-pressed',String(+b.dataset.bin===i));
    $('#axTip').textContent=stamp(r.from)+' 至 '+stamp(r.until)+' · '+labels[metric]+' '+value(metric,r[metric])+
      (metric==='cost'&&r.gaps?' · 缺 '+r.gaps+' 次':'')+' · '+r.attempts+' 次执行';
  }
  function chart(){
    const axis=data.series,high=Math.max(...axis.map(r=>r[metric]||0));
    const tick=at=>data.period==='24h'?stamp(at).slice(-5):stamp(at).slice(0,5);
    $('#axChart').innerHTML=`<small>峰值 ${value(metric,high||axis.find(r=>r[metric]===0)?.[metric])}</small>
      <div class="axBars">${axis.map((r,i)=>{
        const n=r[metric],h=n>0?Math.max(2,n/high*100):0;
        return `<button type="button" data-bin="${i}" aria-label="${stamp(r.from)} ${labels[metric]} ${value(metric,n)}">
          <svg aria-hidden="true" viewBox="0 0 18 100" preserveAspectRatio="none"><rect width="18" x="0" y="${100-h}" height="${h}" fill="currentColor" rx="1.8"/></svg></button>`;
      }).join('')}</div>
      <div class="axLine"><small>${tick(data.from)}</small><small>${tick(data.from+(data.until-data.from)/2)}</small><small>${tick(data.until)}</small></div>`;
    tip(focus>=0&&focus<axis.length?focus:axis.length-1);
  }
  function pager(el,r,size){
    const pages=Math.max(1,Math.ceil(r.total/size));
    el.innerHTML=`<small>共 ${r.total} ${size===12?'组':'次'} · ${r.page} / ${pages}</small><div class="axRow"><button data-move="-1" ${r.page>1?'':'disabled'}>上一页</button><button data-move="1" ${r.page<pages?'':'disabled'}>下一页</button></div>`;
  }
  function name(x){return data.group==='source'?label('source',x.name):x.name||'未记录'+groups[data.group];}
  function sub(x){
    const f=x.filter;
    if(f.agent)return f.node+' / '+f.agent+(x.current?'':' · 历史档案 '+(f.identity?.slice(0,8)||'未知'));
    if(f.node)return (x.name===f.node?'':f.node+' · ')+(x.current?'当前设备':'历史设备');
    return groups[data.group];
  }
  function rows(){
    const keys=cost?['cost','tokens','priced','gaps']:staff?['success','rate','mean','score']:['jobs','success','retries','p95'];
    if(!keys.includes(data.sort)&&data.sort!=='attempts')keys[keys.length-1]=data.sort;
    const headers=[groups[data.group],...keys.map(k=>labels[k]),'操作'];
    $('#axRows').innerHTML=`<div class="axTable axHead">${headers.map(v=>`<span>${v}</span>`).join('')}</div>`+
      (data.items.map((x,i)=>`<article class="axTable">
        <div class="axKey"><strong>${esc(name(x))}</strong><small>${esc(sub(x))} · ${x.attempts} 次执行</small></div>
        ${keys.map(k=>`<div><small>${labels[k]}</small><b>${value(k,x[k])}</b>${k==='score'?`<em>${x.ratings} 条评价</em>`:k==='cost'&&x.gaps?'<em>部分未计价</em>':''}</div>`).join('')}
        <button class="simple" data-row="${i}" ${x.attempts?'':'disabled'}>明细 ${icon('next')}</button>
      </article>`).join('')||'<p class="axEmpty">选定范围没有结束记录，请调整筛选。</p>');
    pager($('#axPager'),data,12);
  }
  const frozen=()=>({...state,period:'custom',from:data.from,until:data.until,page:1});
  async function details(which,labelText,page=1){
    if(!here()||!operationOnline())return;
    const n=++detailSeq;
    detailScope=which;detailLabel=labelText;
    $('#axDetailTitle').textContent=labelText;
    $('#axDetailState').textContent='正在读取执行明细…';
    $('#axDetail').replaceChildren();$('#axDetailPager').replaceChildren();
    if(!dialog.open)dialog.showModal();
    try{
      const r=await request('analytics/report',{...frozen(),...which,mode:'details',page});
      if(!here()||n!==detailSeq||!dialog.open)return;
      $('#axDetailState').textContent=full(r.from)+' 至 '+full(r.until);
      $('#axDetail').innerHTML=r.items.map(x=>`<article>
        <div class="axLine"><strong>${esc(x.node+' / '+x.agent)}</strong><span>${states[x.outcome]} · 第 ${x.attempt} 次</span></div>
        <p>${stamp(x.endedAt)} · ${value('mean',x.duration)} · ${esc(x.department||'未记录部门')}</p>
        <p>${esc(x.model||'未记录模型')} · ${value('tokens',x.tokens)} Token · ${x.cost===null?price[x.pricing]||'未计价':value('cost',x.cost)}</p>
        <div class="axLine"><small>${esc(x.jobId)}${x.score?' · '+x.score+' 分':''}</small>
        <button class="simple" data-action="job" data-id="${esc(x.jobId)}">查看任务</button></div></article>`).join('')||'<p>没有匹配的结束记录。</p>';
      pager($('#axDetailPager'),r,20);
      $('#axDetailPager').dataset.page=String(r.page);
      dialog.scrollTop=0;
    }catch(e){if(here()&&n===detailSeq)$('#axDetailState').textContent=e.status?e.message:'无法读取明细，请重试';}
  }
  async function load(next=state){
    if(!here()||dialog.open)return;
    if(!operationOnline())return toast('请恢复连接后再查询');
    const n=++seq;pending=true;board.inert=true;
    if($('#axCsv'))$('#axCsv').disabled=true;
    $('#axWarning').textContent='正在更新分析…';
    try{
      const result=await request('analytics/report',next);
      if(!here()||n!==seq)return;
      data=result;state={...next,page:data.page};last=Date.now();dirty=false;
      $('#axGroup').value=state.group;$('#axSort').value=state.sort;
      populate();summary();chart();rows();
      $('#axWarning').textContent='';
      board.hidden=false;
      if($('#axCsv'))$('#axCsv').disabled=!data.total;
    }catch(e){
      if(here()&&n===seq){
        board.hidden=true;
        $('#axWarning').textContent=e.status?e.message:'无法读取分析，请刷新重试。';
      }
    }finally{if(here()&&n===seq){pending=false;board.inert=false;}}
  }
  root.tick=force=>{
    if(!pending&&!dirty&&!dialog.open&&(force||Date.now()-last>=60000&&!root.contains(document.activeElement)))load();
  };
  const form=$('#axFilters');
  form.oninput=()=>{
    dirty=true;
    if(pending){seq++;pending=false;}
    board.inert=true;
    $('#axWarning').textContent='筛选已修改，点击「应用筛选」更新报表。';
    if($('#axCsv'))$('#axCsv').disabled=true;
  };
  $('#axPeriod').onchange=()=>{
    $('#axCustom').hidden=$('#axPeriod').value!=='custom';
    if(!$('#axCustom').hidden&&data){
      $('#axFrom').value=local(data.from);$('#axUntil').value=local(data.until);
    }
  };
  $('#axMore').onclick=()=>extra($('#axExtra').hidden);
  $('#axClear').onclick=()=>{extra(false);focus=-1;load(init());};
  form.onsubmit=e=>{
    e.preventDefault();
    const next={...init(),period:$('#axPeriod').value,quality:$('#axQuality').value,sort:state.sort,group:state.group};
    for(const [k,el] of Object.entries(fields))if(el.value)next[k]=el.value==='missing'?null:el.value.slice(1);
    if(next.period==='custom'){
      next.from=new Date($('#axFrom').value).getTime();next.until=new Date($('#axUntil').value).getTime();
      if(!Number.isFinite(next.from)||!Number.isFinite(next.until)||local(next.from)!==$('#axFrom').value||local(next.until)!==$('#axUntil').value){
        $('#axWarning').textContent='请核对本地起止时间';return;
      }
    }
    focus=-1;load(next);
  };
  $('#axGroup').onchange=e=>load({...state,group:e.target.value,page:1});
  $('#axSort').onchange=e=>load({...state,sort:e.target.value,page:1});
  $('#axMetric').value=metric;
  $('#axMetric').onchange=e=>{metric=e.target.value;chart();};
  $('#axClose').onclick=()=>dialog.close();
  root.onclick=e=>{
    const b=e.target.closest('button');
    if(!b||!here())return;
    if(b.dataset.action==='job'){dialog.close();return;}
    if(!data||pending)return;
    if(b.dataset.bin!==undefined)return tip(+b.dataset.bin);
    if(b.dataset.ax==='all')return details({},'全部执行明细');
    if(b.dataset.row!==undefined){
      const row=data.items[+b.dataset.row];
      return details(row.filter,name(row)+' · 执行明细');
    }
    if(b.dataset.move){
      if(dialog.open)return details(detailScope,detailLabel,+$('#axDetailPager').dataset.page+Number(b.dataset.move));
      return load({...state,page:data.page+Number(b.dataset.move)});
    }
  };
  if(isAdmin())$('#axCsv').onclick=async e=>{
    if(!here()||!data||pending||!operationOnline())return;
    const el=e.currentTarget,n=seq;
    el.disabled=true;
    try{
      const file=await request('analytics/report',{...frozen(),mode:'export'});
      if(!here()||seq!==n)return;
      const a=document.createElement('a'),url=URL.createObjectURL(new Blob([file.content],{type:'text/csv;charset=utf-8'}));
      a.href=url;a.download=file.filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),3000);
    }catch(err){if(here())toast(err.status?err.message:'导出未完成，请重试');}
    finally{if(here()&&n===seq)el.disabled=false;}
  };
  populate();load();
}
