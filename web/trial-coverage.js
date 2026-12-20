'use strict';

// Both tabs share one immutable report and one selection. A name, a role,
// or the same Agent ID on a different Mac never identifies a trial target.
function trialCoverage(report,selection,prior){
  const groups={missing:'待试',issue:'异常',active:'进行中',passed:'已匹配',excluded:'未纳入'};
  const states={
    missing:['missing','无记录','核对工作区和权限后，可发送首次试单。'],
    expired:['missing','已过期','上次匹配在检查时段外，可重新试单。'],
    changed:['missing','配置变化','旧证明已失效，请核对当前设备和模型。'],
    queued:['active','排队中','已有试单，请等待领取后刷新。'],
    running:['active','执行中','请等待本次试单结束后刷新。'],
    review:['issue','待核查','请在任务队列核查执行结果，避免重复操作。'],
    failed:['issue','执行失败','请先核对执行记录和模型服务。'],
    cancelled:['issue','已取消','请先核对排队时长和配置变化。'],
    mismatch:['issue','回复不匹配','请核对模型和输出，标准回复应为 CLAWPOOL_OK。'],
    passed:['passed','已匹配','']
  };
  const slug=id=>typeof id==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id);
  const requireData=ok=>{if(!ok)throw Error('试单覆盖数据不完整');};
  const entries=new Map(),rows=[],seen=new Set();
  const names=new Map(pool.nodes.map(n=>[n.id,n.name||'']));
  const counts={missing:0,issue:0,active:0,passed:0,excluded:0};
  for(const n of report.nodes){
    requireData(slug(n?.id)&&!seen.has(n.id)&&Array.isArray(n.coverage)&&Array.isArray(n.agents)&&
      Array.isArray(n.issues)&&typeof n.trialReady==='boolean');
    seen.add(n.id);
    const name=names.get(n.id)||'';
    const eligible=new Map();
    for(const a of n.agents){
      requireData(slug(a?.id)&&!eligible.has(a.id)&&typeof a.version==='string'&&/^[a-f0-9]{64}$/.test(a.version));
      eligible.set(a.id,a.version);
    }
    for(const a of n.coverage){
      requireData(slug(a?.id)&&a.eligible===eligible.has(a.id)&&Array.isArray(a.roles)&&a.roles.every(slug)&&
        typeof a.model==='string'&&typeof a.state==='string'&&Object.hasOwn(states,a.state)&&
        typeof a.reason==='string'&&typeof a.action==='string'&&['ready','busy','unavailable'].includes(a.availability)&&
        (a.at===null||typeof a.at==='string'&&Number.isFinite(Date.parse(a.at))));
      const key=n.id+'/'+a.id;
      requireData(!entries.has(key));
      const [category,label,hint]=states[a.state];
      const group=a.eligible?category:'excluded';
      const selectable=n.trialReady&&a.eligible&&category!=='active'&&a.state!=='review';
      const target={node:n.id,agent:a.id,version:eligible.get(a.id)};
      const search=[name,n.id,a.id,a.model,...a.roles].join('\n').toLowerCase();
      const row={key,target,name,agent:a,group,label,hint,selectable,search};
      counts[group]++;
      entries.set(key,row);
      rows.push(row);
      eligible.delete(a.id);
    }
    requireData(!eligible.size);
  }
  const total=rows.length,eligible=total-counts.excluded;
  const member=(node,agent)=>entries.get(node+'/'+agent);
  const info=`标准试单匹配 ${counts.passed}/${eligible} · 待试 ${counts.missing} · 异常 ${counts.issue} · 进行中 ${counts.active} · 未纳入 ${counts.excluded}`;
  const position=prior??{filter:'all',query:'',page:0};
  function markup(){
    const stats=[['已发现',total],['有效',eligible],['未纳入',counts.excluded],['已匹配',counts.passed+'/'+eligible]];
    return `<section id="tcView" aria-label="试单覆盖">
      <div id="tcSummary">
        <div class="tcStats" data-wide="${total>=100}">${stats.map(([label,value])=>`<div><span>${label}</span><strong>${value}</strong></div>`).join('')}</div>
        <p>近 ${esc(report.hours)} 小时 · ${report.nodes.length} 台 Mac${report.agent?' · 指定 '+esc(report.agent):''} · ${esc(date(report.checkedAt))}</p>
        <p>待试 ${counts.missing} · 异常 ${counts.issue} · 进行中 ${counts.active}。普通任务不计入匹配。</p>
      </div>
      <div class="tcFilters">
        <label><span>查找成员</span>
          <input id="tcSearch" type="search" maxlength="192" autocomplete="off" autocapitalize="none" spellcheck="false"
            placeholder="Mac、智能体、岗位或模型" value="${esc(position.query)}"></label>
        <label><span>试单状态</span><select id="tcFilter">
          ${option('all','全部成员')+Object.entries(groups).map(([k,v])=>option(k,v+' · '+counts[k])).join('')+option('selected','已选')}
          <optgroup label="有效成员 · 细分状态">${Object.entries(states).filter(([k])=>k!=='passed')
            .map(([k,[,v]])=>option('state-'+k,v)).join('')}</optgroup>
        </select></label>
      </div>
      <div class="tcControls">
        <span id="tcRange" role="status"></span>
        <button type="button" id="tcPick" disabled>勾选本页待试项</button>
      </div>
      <p id="tcHint">仅补选可试单的无记录、已过期或配置变化项。跨页保留，刷新清空。发送前需确认。</p>
      <div id="tcList"></div>
      <div class="tcPager">
        <button type="button" id="tcPrev">上一页</button><span id="tcPage"></span>
        <button type="button" id="tcNext">下一页</button>
      </div>
    </section>`;
  }
  function item(row,locked){
    const {key,target,name,agent:a,group,label,hint,selectable}=row;
    const allowed=selectable&&!locked;
    const action=[a.availability!=='ready'||!a.eligible?a.reason:'',a.action].filter(Boolean).join(' · ');
    const advice=!a.eligible?'':hint;
    const time=a.at?esc(date(a.at)):'';
    const ids=`data-node="${esc(target.node)}" data-agent="${esc(a.id)}"`;
    const mac=name?name+' · '+target.node:target.node;
    const caption=group==='excluded'?'未纳入':label;
    return `<article class="tcItem" ${ids} data-state="${a.state}" data-group="${group}" data-eligible="${a.eligible}">
      <label class="tcIdentity">
        <input type="checkbox" ${ids} aria-label="选择 ${esc(target.node)} 的 ${esc(a.id)}"
          ${selection.has(key)?'checked':''} ${allowed?'':'disabled'}>
        <span><strong>${esc(a.id)}</strong><span class="tcMac">${esc(mac)}</span></span>
      </label>
      <div class="tcDetails">
        <div class="tcMeta">${a.roles.length?'岗位 '+esc(a.roles.join('、'))+' · ':''}模型 ${val(a.model)}</div>
        ${action?`<p class="tcReason">${esc(action)}</p>`:''}
        ${advice?`<p>${esc(advice)}</p>`:''}
      </div>
      <div class="tcState"><span>${caption}</span>
        ${time?`<small>${group==='excluded'?label+' · ':''}${time}</small>`:''}</div>
      <a class="tcLink" href="${agentRoute({id:target.node},a.id)}" aria-label="查看 ${esc(target.node)} 的 ${esc(a.id)}">查看成员${icon('next')}</a>
    </article>`;
  }
  function bind({get,live,pending,choose,notice,close}){
    const list=get('#tcList'),filter=get('#tcFilter'),search=get('#tcSearch');
    const prev=get('#tcPrev'),next=get('#tcNext'),pick=get('#tcPick'),range=get('#tcRange');
    const size=10;
    filter.value=position.filter;
    let shown=[];
    function paint(){
      const {filter,query}=position,q=query.trim().toLowerCase();
      const filtered=rows.filter(row=>(filter==='all'||filter===row.group||
        (filter==='selected'&&selection.has(row.key))||(row.agent.eligible&&filter==='state-'+row.agent.state))&&
        (!q||row.search.includes(q)));
      const pages=Math.ceil(filtered.length/size);
      position.page=Math.min(position.page,Math.max(0,pages-1));
      const start=position.page*size,locked=!!pending();
      shown=filtered.slice(start,start+size);
      list.innerHTML=shown.map(row=>item(row,locked)).join('')||
        `<p class="tcEmpty">${!total?'本次范围没有上报的成员，请在检查报告核对设备心跳和筛选范围。':
          filter==='selected'&&!q?'尚未勾选成员。':'没有符合条件的成员，请调整搜索或筛选。'}</p>`;
      range.textContent=filtered.length?'第 '+(start+1)+'–'+(start+shown.length)+' 项，共 '+filtered.length+' 项':'共 0 项';
      get('#tcPage').textContent=pages?(position.page+1)+' / '+pages:'0 / 0';
      prev.disabled=!position.page;
      next.disabled=position.page+1>=pages;
      update();
    }
    const candidates=()=>shown.filter(r=>r.selectable&&r.group==='missing'&&!selection.has(r.key));
    function update(){
      pick.disabled=!!pending()||!candidates().length;
      for(const input of list.querySelectorAll('input')){
        const {node,agent}=input.dataset;
        input.checked=selection.has(node+'/'+agent);
      }
    }
    function reset(){
      if(!live())return;
      notice('');
      position.filter=filter.value;
      position.query=search.value;
      position.page=0;
      paint();
    }
    function step(delta){
      if(!live())return;
      notice('');
      position.page+=delta;
      paint();
      range.tabIndex=-1;
      range.focus({preventScroll:true});
      range.scrollIntoView({block:'start'});
    }
    search.oninput=filter.onchange=reset;
    prev.onclick=()=>step(-1);
    next.onclick=()=>step(1);
    pick.onclick=()=>{
      if(!live()||pending())return;
      choose(candidates(),true);
      update();
    };
    list.onchange=e=>{
      if(!live()||pending()||!e.target.matches('input[data-agent]'))return;
      const input=e.target,{node,agent}=input.dataset;
      const row=member(node,agent);
      if(shown.includes(row))choose([row],input.checked);
      if(position.filter==='selected')paint();
      else update();
    };
    list.onclick=e=>{
      const link=e.target.closest('.tcLink');
      if(!link)return;
      if(!live()){e.preventDefault();return;}
      if(!e.ctrlKey&&!e.metaKey&&!e.shiftKey&&!e.altKey)close();
    };
    paint();
    return paint;
  }
  return {member,info,markup,bind,position};
}
