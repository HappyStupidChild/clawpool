'use strict';

// Keep filters out of URLs and browser storage. Only a round trip through a
// machine's detail pages retains them. setupRoute always clears batch IDs.
const nodeList=(()=>{
  const size=12;
  const get=id=>$('#nf'+id);
  const fieldNames={department:'部门',group:'资源分组',tag:'标签',agent:'智能体 ID',claw:'OpenClaw 版本',worker:'Worker 版本',transport:'接入方式',
    grants:'调度端托管',updateMode:'Worker 远程升级'};
  const facetLabel=(key,raw)=>{
    if(key==='grants')return ({unknown:'未上报托管范围',unmanaged:'未启用受控管理',fixed:'仅固定授权',delegated:'已托管至少一项'})[raw]||
      '已托管 · '+delegationNames[raw];
    if(key==='updateMode')return ({enabled:'已允许远程升级',disabled:'未授权或暂不可用',unknown:'未上报升级能力'})[raw];
    return raw;
  };
  const signals={free:'有空闲并发',busy:'已无空闲并发',pressure:'资源紧张',disk:'磁盘空间不足'};
  const extra={different:'Worker 版本与控制端不同',unreported:'未上报 Worker 版本',delivery:'回传积压或异常',
    ceiling:'并发目标待放行',startup:'上次发现登录自启异常'};
  const ordering={cpu:'CPU 从高到低',memory:'内存从高到低',free:'空闲并发从多到少',active:'执行中从多到少',
    disk:'在线设备磁盘可用空间从少到多',seen:'最近心跳从早到晚'};
  const fieldId=key=>key[0].toUpperCase()+key.slice(1);
  const fields=()=>Object.keys(fieldNames).filter(key=>['grants','updateMode'].includes(key)?isAdmin()&&!pool.demo:
    key==='transport'?!pool.demo:key!=='worker'||canOperate());
  const conditions=()=>({...signals,...(canOperate()?extra:{}),...(isAdmin()&&!pool.demo?{commissioning:'待勾选接单设置'}:{})});
  let query={},index=1,expanded=false,shown=[],all=[],reviewPage=null;
  let diagnostics;
  function reset(){
    diagnostics=null;
    query={};index=1;expanded=false;shown=[];all=[];reviewPage=null;
  }
  function route(){
    if(page!=='nodes'){reset();return;}
    reviewPage=null;
    if(!deviceId){
      $('#search').value=query.q||'';
      $('#status').value=query.status||'';
    }
  }
  function mount(){
    const field=key=>`<label>${esc(fieldNames[key])}<select id="nf${fieldId(key)}"></select></label>`;
    update($('#content'),`<section id="nfList" aria-label="节点清单">
      ${isAdmin()&&!pool.demo?`<section class="panel" id="nfHealth" aria-label="调度端自动体检">
        <div class="nfHealthHead">
          <div class="nfHealthTitle">${icon('events')}<h2>调度端自动体检</h2><span id="nfVerdict" role="status">正在读取</span></div>
          <div class="nfButtons">
            <a href="#management/services" id="nfServices">${icon('controls')}体检范围</a>
            <a href="#certificates" id="nfCertificates">${icon('certShield')}证书管理</a>
            <button type="button" id="nfRead" class="simple" title="读取最近一次体检报告">${icon('refresh')}刷新报告</button>
            <button type="button" id="nfToggle" aria-controls="nfReport" aria-expanded="false">查看详情</button>
          </div>
        </div>
        <p id="nfHealthHint">正在核对服务和登录启动状态…</p>
        <div id="nfReport" hidden></div>
      </section>`:''}
      <div id="nfTools"></div>
      <div class="panel nfPanel">
        <div class="nfHead">
          <div id="nfSummary"></div>
          <div class="nfButtons">
            <button type="button" id="nfExpand" aria-controls="nfFields">
              <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h6m4 0h8M3 18h10m4 0h4"/><circle cx="11" cy="6" r="2"/><circle cx="15" cy="18" r="2"/></svg>
              <span id="nfCaption"></span></button>
            <button type="button" id="nfReset" class="simple">重置筛选</button>
          </div>
        </div>
        <div id="nfFields" hidden>
          ${fields().map(field).join('')}
          <label>当前状况<select id="nfSignal">${option('','不限')+options(conditions())}</select></label>
          <label>排列顺序<select id="nfSort">${option('','按设备 ID')+options(ordering)}</select></label>
          <p><span id="nfLimits"></span>空闲并发按整台设备计算，实际派单还要核对岗位、技能与权限。${isAdmin()&&!pool.demo?'托管与远程升级分别按最近一次上报筛选，执行前仍需核对当前授权。<a href="#management/dispatch">调整阈值</a>':''}</p>
        </div>
        <div id="nfApplied" hidden></div>
      </div>
      <div id="nfBar">
        <div class="nfButtons" id="nfPages">
          <button type="button" id="nfPrev" aria-label="节点上一页">${icon('next')}</button>
          <span id="nfPage" role="status"></span>
          <button type="button" id="nfNext" aria-label="节点下一页">${icon('next')}</button>
        </div>
        ${canOperate()?`<div class="nfButtons">
          <button type="button" id="nfPickPage"></button>
          <button type="button" id="nfPickAll"></button>
        </div>`:''}
      </div>
      ${nodeActions()}
      <p id="nfMissing" hidden></p>
      <div id="nfRows"></div>
      <div class="nfEnd" hidden>
        <button type="button" id="nfBack">上一页</button>
        <button type="button" id="nfTop" class="simple">回到筛选</button>
        <button type="button" id="nfForward">下一页</button>
      </div>
      ${canOperate()?`<dialog id="nfDialog" aria-labelledby="nfTitle">
        <div class="dialogHead"><h2 id="nfTitle">已选设备</h2>
          <button type="button" id="nfClose" aria-label="关闭已选设备">${icon('x')}</button></div>
        <div class="nfReviewHead"><p id="nfNote" role="status"></p>
          <button type="button" id="nfDropHidden">移除本页外的选择</button></div>
        <div id="nfSelected" data-scroll-key="chosen"></div>
        <p class="nfFoot">按设备 ID 保留选择。这里只调整本次勾选，不更改设备。</p>
      </dialog>`:''}
    </section>`);
    diagnostics=get('Health')?localReport(get('Health')):null;
    get('Signal').value=query.signal||'';
    get('Sort').value=query.sort||'';
    get('Expand').onclick=()=>{expanded=!expanded;displayFields();};
    get('Applied').onclick=e=>{
      const key=e.target.closest('[data-nf-clear]')?.dataset.nfClear;
      if(!key||!Object.hasOwn(query,key))return;
      delete query[key];
      if(key==='signal'||key==='sort')get(fieldId(key)).value='';
      index=1;render();
      (get('Applied').querySelector('button')||get('Expand')).focus({preventScroll:true});
    };
    get('Reset').onclick=()=>{
      query={};index=1;
      $('#search').value=$('#status').value=get('Signal').value=get('Sort').value='';
      render();
    };
    get('Fields').onchange=()=>{
      for(const key of fields()){
        const value=get(fieldId(key)).value;
        if(value)query[key]=value.slice(1);
        else delete query[key];
      }
      query.signal=get('Signal').value;
      query.sort=get('Sort').value;
      index=1;render();
    };
    get('Prev').onclick=()=>move(-1);
    get('Next').onclick=()=>move(1);
    get('Back').onclick=()=>move(-1,true);
    get('Forward').onclick=()=>move(1,true);
    get('Top').onclick=()=>{$('#search').scrollIntoView({block:'center'});get('Expand').focus({preventScroll:true});};
    if(!canOperate())return;
    get('PickPage').onclick=()=>pick(shown,!shown.every(id=>batch.has(id)));
    get('PickAll').onclick=()=>pick(all,true);
    get('Rows').onchange=e=>{
      const id=e.target.dataset.selectNode;
      if(id!==undefined)pick(id?[id]:shown,e.target.checked);
    };
    get('Review').onclick=()=>{
      // Freeze the meaning of "this page" while the user reviews the IDs.
      // Live telemetry may change the ranking on the page underneath.
      reviewPage=new Set(shown);
      review();
      get('Dialog').showModal();
    };
    get('Close').onclick=()=>get('Dialog').close();
    get('Dialog').onclose=()=>{if(!get('Dialog')?.open)reviewPage=null;};
    get('DropHidden').onclick=()=>pick([...batch].filter(id=>!reviewPage.has(id)),false);
    get('Selected').onclick=e=>{
      const remove=e.target.closest('[data-nf-remove]');
      if(!remove)return;
      const buttons=[...get('Selected').querySelectorAll('button')],i=buttons.indexOf(remove);
      pick([remove.dataset.nfRemove],false);
      if(batch.size)get('Selected').querySelectorAll('button')[Math.min(i,batch.size-1)]?.focus({preventScroll:true});
    };
  }

  // Keep the disclosure and refresh controls mounted while replacing only the
  // read-only report. Late replies must never populate a new route or session.
  function localReport(panel){
    const owner=pool.user?.id,token=activeToken;
    const current=()=>panel.isConnected&&page==='nodes'&&!deviceId&&pool&&!pool.demo&&isAdmin()&&
      owner===pool.user?.id&&activeToken===token&&sessionStorage.getItem(tokenKey)===token;
    const labels={
      startup:'登录启动',docker:'Docker',pool:'调度器',edge:'执行机入口',worker:'本机执行机',
      openclaw:'OpenClaw',remote:'远程桌面',monitor:'监控',gateway:'模型网关',queues:'任务队列',paperclip:'Paperclip'
    };
    const states={error:'异常',warn:'需注意',unknown:'待确认',ok:'正常'};
    const verdict=get('Verdict'),hint=get('HealthHint'),list=get('Report'),toggle=get('Toggle'),reload=get('Read');
    const summary=(state,title,text)=>{
      verdict.dataset.state=state;
      if(verdict.textContent!==title)verdict.textContent=title;
      hint.textContent=text;
    };
    let latest=null;
    function emptyReport(title,message){
      latest=null;
      summary('unknown',title,message);
      update(list,'<p>请核对调度端 Mac 上的自动体检服务、网络和登录启动设置，再刷新报告。</p>');
    }
    function paint(data){
      if(!Number.isSafeInteger(data?.checkedAt)||data.checkedAt<=0||!Array.isArray(data.checks)||!data.checks.length)
        return emptyReport(...(reportProblem(data?.issue)||['暂无报告','还未收到调度端 Mac 的检测结果。']));
      const when=date(data.checkedAt);
      if(data.stale!==false||pool.now-data.checkedAt>=180000||data.checkedAt>pool.now+15000)
        return emptyReport('报告已过期','上次检测于 '+when+'，当前状态待确认。');
      latest=data.checkedAt;
      const checks=Object.entries(labels).map(([id,label])=>{
        const matches=data.checks.filter(c=>c?.id===id);
        const item=matches.length===1?matches[0]:null;
        return typeof item?.state==='string'&&Object.hasOwn(states,item.state)&&typeof item.detail==='string'&&item.detail.trim()?
          {label,state:item.state,detail:item.detail,required:item.required!==false||['startup','docker','pool'].includes(id)}:
          {label,state:'unknown',detail:'缺少有效的检测结果。',required:true};
      });
      const order=Object.keys(states);
      const active=checks.filter(c=>c.required).sort((a,b)=>order.indexOf(a.state)-order.indexOf(b.state));
      const excluded=checks.length-active.length;
      const issues=active.filter(c=>c.state!=='ok');
      const first=issues.slice(0,3).map(c=>c.label).join('、');
      summary(active[0].state,issues.length?issues.length+' 项待处理':active.length+' 项正常',
        (first?first+(issues.length>3?'等':'')+' · ':'')+(excluded?excluded+' 项可选服务未计入 · ':'')+'检测于 '+when+' · 自动刷新');
      update(list,active.map(c=>`<div class="nfCheck"><div><strong>${c.label}</strong>
        <span data-state="${c.state}">${states[c.state]}</span></div><p>${esc(c.detail)}</p></div>`).join(''));
    }
    let next=0,busy=false,serial=0;
    async function read(force=false){
      if(!current())return;
      if(!$('#warning').hidden){
        serial++;busy=false;next=0;
        reload.setAttribute('aria-disabled','true');
        reload.removeAttribute('aria-busy');
        return emptyReport('同步中断','连接恢复后自动读取最新报告。');
      }
      if(latest&&pool.now-latest>=180000){
        emptyReport('报告已过期','上次检测于 '+date(latest)+'，当前状态待确认。');
        next=0;
      }
      if(busy||(!force&&performance.now()<next))return;
      const ticket=++serial;
      busy=true;
      reload.setAttribute('aria-disabled','true');
      reload.setAttribute('aria-busy','true');
      try{
        const data=await request('local-diagnostics');
        if(ticket===serial&&current())paint(data);
      }catch{
        if(ticket===serial&&current())emptyReport('读取失败','暂时无法核对调度端状态，请稍后重试。');
      }finally{
        if(ticket===serial){
          busy=false;next=performance.now()+30000;
          reload.removeAttribute('aria-disabled');
          reload.removeAttribute('aria-busy');
        }
      }
    }
    reload.onclick=()=>read(true);
    toggle.onclick=()=>{
      list.hidden=!list.hidden;
      toggle.setAttribute('aria-expanded',String(!list.hidden));
      toggle.textContent=list.hidden?'查看详情':'收起详情';
    };
    return read;
  }

  function displayFields(){
    get('Fields').hidden=!expanded;
    get('Expand').setAttribute('aria-expanded',String(expanded));
    get('Caption').textContent=expanded?'收起筛选':'筛选与排序';
    const labels=[];
    for(const key of fields()){
      const raw=query[key];
      if(raw===undefined)continue;
      labels.push([key,fieldNames[key]+' · '+(facetLabel(key,raw)||'（未上报或未设置）')]);
    }
    if(query.signal)labels.push(['signal',conditions()[query.signal]]);
    if(query.sort)labels.push(['sort',ordering[query.sort]]);
    get('Applied').hidden=expanded||!labels.length;
    update(get('Applied'),labels.map(([key,label])=>`<button type="button" data-nf-clear="${key}" aria-label="取消${esc(label)}">${esc(label)}${icon('x')}</button>`).join(''));
  }
  function facets(){
    for(const key of fields()){
      const select=get(fieldId(key)),values=nodeFilter.values(pool.nodes,key);
      const chosen=query[key],labels=key==='agent'?nodeAgentLabels(pool.nodes,true):null;
      // A disappearing value must match zero rows, never broaden to "all".
      const gone=chosen!==undefined&&!values.includes(chosen);
      if(gone)values.push(chosen);
      update(select,option('','全部')+values.map(raw=>option('='+raw,(raw?'「'+(labels?.get(raw)||facetLabel(key,raw))+'」':'（未上报或未设置）')+
        (gone&&raw===chosen?' · 已无匹配':''))).join(''));
      const value=chosen===undefined?'':'='+chosen;
      if(select.value!==value)select.value=value;
    }
    displayFields();
  }
  function move(by,scroll=false){
    index+=by;render();
    if(scroll){
      get('Bar').scrollIntoView({block:'start'});
      get('Page').tabIndex=-1;get('Page').focus({preventScroll:true});
    }
  }
  function render(){
    if(!get('List'))mount();
    const {cpu=92,memory=88,diskGB=10}=pool.dispatchLimits||{};
    get('Limits').textContent=`资源紧张指在线设备 CPU 达到 ${cpu}% 或内存达到 ${memory}%。磁盘不足指可用空间低于 ${formatDisk(diskGB)}。`;
    if((query.q||'')!==$('#search').value||(query.status||'')!==$('#status').value)index=1;
    query.q=$('#search').value;query.status=$('#status').value;
    update(get('Tools'),nodeTools());
    facets();
    const matches=nodeFilter.query(pool.nodes,query,pool.controllerVersion);
    const pages=Math.ceil(matches.length/size)||1;
    index=Math.max(1,Math.min(index,pages));
    const rows=matches.slice((index-1)*size,index*size);
    all=matches.map(n=>n.id);shown=rows.map(n=>n.id);
    const free=matches.reduce((sum,n)=>sum+nodeFilter.free(n),0);
    const connected=matches.filter(n=>n.online).length;
    update(get('Summary'),`<span>匹配 <strong>${all.length}</strong> / ${pool.nodes.length} 台</span>
      <span>在线 <strong>${connected}</strong></span><span>空闲并发 <strong>${free}</strong></span>`);
    get('Prev').disabled=get('Back').disabled=index===1;
    get('Next').disabled=get('Forward').disabled=index===pages;
    get('Back').parentElement.hidden=get('Pages').hidden=pages===1;
    get('Bar').hidden=!matches.length||(!canOperate()&&pages===1);
    if(canOperate())get('PickPage').hidden=pages===1;
    get('Page').textContent=index+' / '+pages;
    const box=get('Rows'),active=document.activeElement;
    const check=box.contains(active)?active.dataset.selectNode:undefined;
    update(box,nodeCards(rows));
    if(check!==undefined&&!active.isConnected){
      const input=[...box.querySelectorAll('[data-select-node]')].find(el=>el.dataset.selectNode===check);
      (input||get('Expand')).focus({preventScroll:true});
    }
    sync();
  }

  function pick(ids,checked){
    if(!canOperate()||submitting||checked&&!$('#warning').hidden)return sync();
    if(!nodeFilter.select(batch,ids,checked))toast('单批最多选择 50 台。已保留原选择，请缩小筛选范围或逐页选择。');
    sync();
  }
  function sync(){
    const note=$('#batchSize');
    if(!pool||!note||page!=='nodes'||deviceId||!canOperate())return;
    diagnostics?.();
    const count=shown.filter(id=>batch.has(id)).length;
    const full=count>0&&count===shown.length;
    const offline=!$('#warning').hidden;
    for(const count of get('Rows').querySelectorAll('[data-detected]'))count.hidden=offline;
    for(const input of get('Rows').querySelectorAll('[data-select-node]')){
      const id=input.dataset.selectNode;
      input.checked=id?batch.has(id):full;
      input.indeterminate=!id&&count>0&&!full;
      input.disabled=offline;
      if(id)input.closest('.rackrow').classList.toggle('nfMarked',input.checked);
    }
    note.textContent=batch.size?`已选 ${batch.size} 台`+(batch.size>count?`（含隐藏的 ${batch.size-count} 台）`:''):`本页 ${shown.length} 台`;
    get('PickPage').textContent=full?'取消本页选择':'选择本页';
    get('PickAll').textContent='选中全部匹配（'+all.length+'）';
    get('PickPage').disabled=!shown.length||offline;
    get('PickAll').disabled=!all.length||offline||all.every(id=>batch.has(id));
    const existing=new Set(pool.nodes.map(n=>n.id));
    const missing=[...batch].filter(id=>!existing.has(id));
    get('Missing').hidden=!missing.length;
    get('Missing').textContent=missing.length?`有 ${missing.length} 台已选设备不在清单中，请点「查看已选」核对并移除。`:'';
    for(const b of get('List').querySelectorAll('.batchOnly'))b.hidden=!batch.size;
    for(const b of get('List').querySelectorAll('.toolbar [data-action]:not([data-action=clearBatch])')){
      b.disabled=offline||!!missing.length;
    }
    if(get('Dialog').open){
      if(!batch.size)get('Dialog').close();
      else if(reviewPage)review();
    }
  }
  function review(){
    const hidden=[...batch].filter(id=>!reviewPage.has(id)).length;
    get('Note').textContent=`已选 ${batch.size} / 50 台，打开清单时有 ${hidden} 台不在本页。`;
    get('DropHidden').disabled=!hidden;
    const nodes=new Map(pool.nodes.map(n=>[n.id,n]));
    const box=get('Selected'),scroll=box.scrollTop;
    const focused=document.activeElement.dataset.nfRemove;
    update(box,[...batch].map(id=>{
      const n=nodes.get(id);
      return `<article><div><strong>${esc(n?.name||id)}</strong>
        <small>${esc([n?.name&&id,n?.department,n?.group,n?nodeStates[nodeStatus(n)]:'不在清单中'].filter(Boolean).join(' · '))}</small>
        ${reviewPage.has(id)?'':'<span>本页外</span>'}</div>
        <button type="button" class="simple" aria-label="移除 ${esc(id)}" data-nf-remove="${esc(id)}">移除</button></article>`;
    }).join(''));
    box.scrollTop=scroll;
    if(focused)[...box.querySelectorAll('button')].find(el=>el.dataset.nfRemove===focused)?.focus({preventScroll:true});
  }
  function info(n){
    const v=n.machine?.version,w=n.workerVersion;
    const mismatch=w&&pool.controllerVersion&&w!==pool.controllerVersion;
    const counts=canOperate()?agentDetection(n):null;
    return `<div class="nfVersion">
      <span>OpenClaw ${esc(v||'未上报')}</span>
      ${pool.demo?'':`<span data-transport title="${esc(transportNote(n))}">${icon('plug')}接入 · ${esc(transportLabel(n))}</span>`}
      ${canOperate()?`<span class="${mismatch?'nfDifferent':''}">Worker ${esc(w||'未上报')}${mismatch?' · '+esc(nodeFilter.workerStatus(w,pool.controllerVersion,pool.workerReleaseVersion)):''}</span>`:''}
      ${counts?`<span data-detected>${n.online?'发现':'上次发现'} ${counts.total} 个智能体 · 可接单 ${counts.ready}</span>`:''}
      <span>空闲 ${nodeFilter.free(n)}</span>
      ${query.sort==='seen'?`<span>最近心跳 ${n.lastSeen?esc(date(n.lastSeen)):'未上报'}</span>`:''}
      ${query.sort==='disk'&&n.online&&!n.lowDisk?`<span>可用磁盘 ${formatDisk(n.machine?.diskFreeGB)}</span>`:''}
      ${n.online&&(n.lowDisk??(n.machine?.diskFreeGB!=null&&n.machine.diskFreeGB<10))?`<span class="nfDifferent">磁盘可用 ${formatDisk(n.machine.diskFreeGB)}</span>`:''}
    </div>`;
  }
  return {reset,route,render,visible:()=>shown,sync,info};
})();
