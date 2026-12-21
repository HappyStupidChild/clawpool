'use strict';

// Keep query results inside the current modal only. A slow response after logout, a
// route change or a newer search must never repopulate a different user's view.
let auditSession=null;
function resetAudit(){
  const current=auditSession;
  if(!current) return;
  auditSession=null;
  current.release();
  current.dialog.close();
  current.dialog.remove();
}

function openAudit(preset=''){
  if(!pool || !isAdmin() || page!=='events' || auditSession?.dialog.open) return;
  resetAudit();
  const dialog=document.createElement('dialog');
  dialog.id='auditDialog';
  dialog.setAttribute('aria-labelledby','auditTitle');
  const zone=Intl.DateTimeFormat().resolvedOptions().timeZone;
  const field=(key,title,hint)=>`<label>${title}<input name="${key}" type="search" maxlength="160" autocapitalize="none" spellcheck="false" placeholder="${hint}"></label>`;
  dialog.innerHTML=`
    <div class="dialogHead">
      <div class="auditTitle"><span>${icon('events')}</span><div>
        <h2 id="auditTitle">审计记录</h2>
        <p>仅管理员可见 · 按序号从新到旧</p>
      </div></div>
      <button type="button" id="auditClose" class="simple" aria-label="关闭审计记录">${icon('x')}</button>
    </div>
    <div class="auditBody" tabindex="0" role="region" aria-label="审计筛选与结果">
      <details id="auditFilters">
        <summary>筛选条件<span id="auditFilterSummary"></span></summary>
        <form id="auditSearch" autocomplete="off">
          ${field('actor','操作人','完整 ID，如 admin')}
          ${field('action','操作关键词','如 approve 或 下载资料')}
          ${field('target','目标关键词','如设备或任务 ID')}
          <label>开始时间（含）<input name="from" type="datetime-local"></label>
          <label>结束时间（不含）<input name="until" type="datetime-local"></label>
          <label>每页条数<select name="limit"><option>20</option><option selected>50</option><option>100</option><option>200</option></select></label>
          <div class="auditOptions">
            <p>本地时间 · ${esc(zone)}。请勿输入令牌或任务正文。</p>
            <div class="tools">
              <button type="button" id="auditClear" class="simple">清除筛选</button>
              <button class="primary" type="submit">${icon('searchIcon')}查询</button>
            </div>
          </div>
        </form>
      </details>
      <p class="error" id="auditError" role="alert"></p>
      <div class="auditTools">
        <strong id="auditCount" role="status" tabindex="-1"></strong>
        <button disabled type="button" id="auditExport">导出本页 JSON</button>
      </div>
      <div id="auditResults"></div>
    </div>
    <div class="auditFoot">
      <span id="auditPage"></span>
      <div class="tools">
        <button type="button" id="auditPrev" disabled>上一页</button>
        <button type="button" id="auditNext" disabled>下一页</button>
      </div>
    </div>`;
  const local=selector=>dialog.querySelector(selector);
  const form=local('#auditSearch'),body=local('.auditBody'),filters=local('#auditFilters');
  const results=local('#auditResults'),status=local('#auditCount'),error=local('#auditError');
  const prev=local('#auditPrev'),next=local('#auditNext'),download=local('#auditExport');
  if(preset==='enrollmentCleanup'){
    form.elements.actor.value=pool.user.id;
    form.elements.action.value='invitations/clear-expired';
  }
  const compact=matchMedia('(max-width:680px), (max-height:545px)');
  filters.open=!compact.matches;
  let snapshot=null, generation=0, url;
  function release(){
    if(url) URL.revokeObjectURL(url);
    url=null;
    snapshot=null;
    generation++;
    form.reset();
    results.replaceChildren();
  }
  const session=auditSession={dialog,release};
  const active=()=>auditSession===session && dialog.open && pool && isAdmin() && page==='events';
  const stamp=new Intl.DateTimeFormat('sv-SE',{dateStyle:'short',timeStyle:'medium',hour12:false});
  const sensitive=/\b(?:Bearer\s+[^\s]+|cp_[A-Za-z0-9_-]{43})/i;
  const safe=value=>sensitive.test(value)?'（已隐藏）':String(value??'');
  function parameters(){
    const q={};
    for(const name of ['actor','action','target']){
      const value=form.elements[name].value.trim();
      if(!value) continue;
      if(value.length>160 || /[\x00-\x1f\x7f]/.test(value) || sensitive.test(value))
        throw Error('筛选词最多 160 字符，不能包含控制字符或访问令牌。');
      q[name]=value;
    }
    for(const name of ['from','until']){
      const raw=form.elements[name].value;
      if(!raw) continue;
      // datetime-local deliberately has no offset. Convert with the browser's local zone.
      const time=new Date(raw);
      if(!Number.isSafeInteger(time.getTime()) || time.getTime()<0 ||
        time.getHours()!==Number(raw.slice(11,13))) throw Error('请输入有效的本地日期和时间。');
      q[name]=time.getTime();
    }
    if(q.from>=q.until) throw Error('结束时间必须晚于开始时间。结束时刻本身不计入结果。');
    q.limit=Number(form.elements.limit.value);
    return q;
  }
  function clearPage(text){
    generation++;
    snapshot=null;
    results.replaceChildren();
    prev.disabled=next.disabled=download.disabled=true;
    status.textContent=text;
    local('#auditPage').textContent='';
    error.textContent='';
    results.removeAttribute('aria-busy');
  }
  function draw(){
    const {rows,trail,nextBefore,params}=snapshot;
    const count=rows.length;
    const summary=[params.actor&&'操作人',params.action&&'操作',params.target&&'目标',
      (params.from!=null || params.until!=null)&&'时间'].filter(Boolean);
    local('#auditFilterSummary').textContent=summary.length?summary.join(' · '):'全部记录';
    local('#auditPage').textContent='第 '+(trail.length+1)+' 页';
    status.textContent=count?'本页 '+count+' 条 · 序号 '+rows[0].seq+(count>1?' 至 '+rows.at(-1).seq:''):'本页 0 条';
    prev.disabled=!trail.length;
    next.disabled=!nextBefore;
    download.disabled=!count;
    if(!count){
      results.innerHTML='<p class="empty">没有符合条件的记录。请调整时间范围或关键词。</p>';
      return;
    }
    results.innerHTML=`<div class="auditTable" role="table" aria-label="审计记录">
      <div role="row" class="auditLabels">${['序号','操作时间','操作人','操作','目标'].map(text=>'<span role="columnheader">'+text+'</span>').join('')}</div>
      ${rows.map(r=>`<div class="auditRecord" role="row">
        <span role="cell" class="auditSeq">#${r.seq}</span>
        <time role="cell" datetime="${new Date(r.at).toISOString()}">${esc(stamp.format(r.at))}</time>
        <span role="cell" class="auditActor"><small>操作人</small><bdi>${esc(r.actor)}</bdi></span>
        <span role="cell"><small>操作</small><bdi>${esc(r.action)}</bdi></span>
        <span role="cell"><small>目标</small><bdi>${esc(r.target||'—')}</bdi></span>
      </div>`).join('')}
    </div>`;
  }
  async function load(trail=[],initial=false){
    if(!active()) return;
    clearPage('正在查询…');
    const ticket=generation;
    let params;
    try { params=parameters(); }
    catch(err){
      status.textContent='请检查条件';
      error.textContent=err.message;
      filters.open=true;
      return;
    }
    if(trail.length) params.before=trail.at(-1);
    results.setAttribute('aria-busy','true');
    try{
      const data=await request('audit/history?'+new URLSearchParams(params));
      if(!active() || generation!==ticket) return;
      // Whitelist only public audit metadata, even if the endpoint gains more fields.
      const rows=data.rows.map(({seq,at,actor,action,target})=>{
        if(!Number.isSafeInteger(seq) || !Number.isSafeInteger(at)) throw Error();
        return {seq,at,actor:safe(actor),action:safe(action),target:safe(target)};
      });
      snapshot={params,trail,rows,nextBefore:data.nextBefore};
      draw();
      if(compact.matches)filters.open=false;
      body.scrollTop=0;
      if(!initial) status.focus({preventScroll:true});
    } catch {
      if(!active() || generation!==ticket) return;
      clearPage('查询未完成');
      filters.open=true;
      error.textContent='无法读取审计记录。请检查网络及管理员权限，再重新查询。';
    } finally {
      if(generation===ticket)results.removeAttribute('aria-busy');
    }
  }
  form.oninput=()=>{
    clearPage('条件已修改，请查询');
    local('#auditFilterSummary').textContent='待查询';
  };
  form.onsubmit=e=>{e.preventDefault();load();};
  local('#auditClear').onclick=()=>{form.reset();load();};
  local('#auditClose').onclick=resetAudit;
  prev.onclick=()=>{if(snapshot?.trail.length)load(snapshot.trail.slice(0,-1));};
  next.onclick=()=>{if(snapshot?.nextBefore)load([...snapshot.trail,snapshot.nextBefore]);};
  download.onclick=()=>{
    if(!active() || !snapshot?.rows.length) return;
    const {rows,trail}=snapshot;
    const at=rows.map(r=>r.at);
    const payload={scope:'currentPage',page:trail.length+1,count:rows.length,
      sequence:{first:rows[0].seq,last:rows.at(-1).seq},timeMs:{min:Math.min(...at),max:Math.max(...at)},rows};
    const blob=new Blob([JSON.stringify(payload,null,2)+'\n'],{type:'application/json;charset=utf-8'});
    if(url)URL.revokeObjectURL(url);
    const href=url=URL.createObjectURL(blob);
    const a=document.createElement('a');
    a.href=href;
    a.download='clawpool-audit-'+payload.sequence.first+'-'+payload.sequence.last+'.json';
    dialog.append(a);
    a.click();
    a.remove();
    setTimeout(()=>{if(href===url){URL.revokeObjectURL(href);url=null;}},2000);
  };
  dialog.addEventListener('close',()=>{if(auditSession===session)resetAudit();},{once:true});
  document.body.append(dialog);
  dialog.showModal();
  load([],true);
}
