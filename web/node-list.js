'use strict';

// Keep filters out of URLs and browser storage. Only a round trip through a
// machine's detail pages retains them. setupRoute always clears batch IDs.
const nodeList=(()=>{
  const size=12;
  const get=id=>$('#nf'+id);
  const fieldNames={department:'部门',group:'资源分组',tag:'标签',agent:'智能体 ID',claw:'OpenClaw 版本',worker:'Worker 版本'};
  const signals={free:'有空闲并发',busy:'已无空闲并发',pressure:'资源紧张',disk:'磁盘不足 10 GB'};
  const extra={different:'Worker 版本与控制端不同',unreported:'未上报 Worker 版本',delivery:'回传积压或异常'};
  const ordering={cpu:'CPU 从高到低',memory:'内存从高到低',free:'空闲并发从多到少',active:'执行中从多到少'};
  const fieldId=key=>key[0].toUpperCase()+key.slice(1);
  const fields=()=>Object.keys(fieldNames).filter(key=>key!=='worker'||canOperate());
  let query={},index=1,expanded=false,shown=[],all=[],reviewPage=null;
  function reset(){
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
          <label>当前状况<select id="nfSignal">${option('','不限')+options(canOperate()?{...signals,...extra}:signals)}</select></label>
          <label>排列顺序<select id="nfSort">${option('','按设备 ID')+options(ordering)}</select></label>
          <p>资源紧张指在线设备 CPU 达到 92% 或内存达到 88%。空闲并发按整台设备计算，实际派单还要核对岗位、技能与权限。</p>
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
    get('Signal').value=query.signal||'';
    get('Sort').value=query.sort||'';
    get('Expand').onclick=()=>{expanded=!expanded;displayFields();};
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

  function displayFields(){
    get('Fields').hidden=!expanded;
    get('Expand').setAttribute('aria-expanded',String(expanded));
    get('Caption').textContent=expanded?'收起筛选':'筛选与排序';
    const labels=[];
    for(const key of fields()){
      const raw=query[key];
      if(raw===undefined)continue;
      labels.push(fieldNames[key]+' · '+(raw||'（未上报或未设置）'));
    }
    if(query.signal)labels.push(signals[query.signal]||extra[query.signal]);
    if(query.sort)labels.push(ordering[query.sort]);
    get('Applied').hidden=expanded||!labels.length;
    update(get('Applied'),labels.map(label=>`<span>${esc(label)}</span>`).join(''));
  }
  function facets(){
    for(const key of fields()){
      const select=get(fieldId(key)),values=nodeFilter.values(pool.nodes,key);
      const chosen=query[key];
      // A disappearing value must match zero rows, never broaden to "all".
      const gone=chosen!==undefined&&!values.includes(chosen);
      if(gone)values.push(chosen);
      update(select,option('','全部')+values.map(raw=>option('='+raw,(raw?'「'+raw+'」':'（未上报或未设置）')+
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
    const count=shown.filter(id=>batch.has(id)).length;
    const full=count>0&&count===shown.length;
    const offline=!$('#warning').hidden;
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
    return `<div class="nfVersion">
      <span>OpenClaw ${esc(v||'未上报')}</span>
      ${canOperate()?`<span class="${mismatch?'nfDifferent':''}">Worker ${esc(w||'未上报')}${mismatch?' · 版本不同':''}</span>`:''}
      <span>空闲 ${nodeFilter.free(n)}</span>
      ${n.online&&n.machine?.diskFreeGB!=null&&n.machine.diskFreeGB<10?`<span class="nfDifferent">磁盘可用 ${esc(n.machine.diskFreeGB)} GB</span>`:''}
    </div>`;
  }
  return {reset,route,render,visible:()=>shown,sync,info};
})();
