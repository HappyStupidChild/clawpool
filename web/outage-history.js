'use strict';

function outageEntry(id){
  if(!canOperate())return '';
  const rows=outageRows();
  if(!rows)return '';
  const row=rows.find(r=>r.id===id);
  return `<div class="panel ohEntry">
    <div>${icon('clock')}<span>心跳中断</span>
      <small>${!row?'近 24 小时无记录':row.occurrences+' 次 · '+(row.active?'持续离线':'最近已恢复心跳')}</small></div>
    ${action('outageHistory',id,'中断记录'+icon('next'))}
  </div>`;
}
function resetOutageHistory(){
  const area=document.getElementById('ohHistory');
  if(!area)return;
  area.replaceChildren();
  if(area.closest('dialog')?.open)area.closest('dialog').close();
}
document.addEventListener('visibilitychange',()=>{if(document.hidden)resetOutageHistory();});
window.addEventListener('pagehide',resetOutageHistory);
window.addEventListener('storage',e=>{if(e.key===null||e.key===tokenKey)resetOutageHistory();});

function checkedOutagePage(data,id,before){
  const positive=n=>Number.isSafeInteger(n)&&n>0;
  if(data?.id!==id||!positive(data.now)||data.now>8640000000000000||
    !Number.isSafeInteger(data.total)||data.total<0||!Array.isArray(data.events)||
    data.events.length>10||data.events.length>data.total||
    (before===null&&data.events.length!==Math.min(data.total,10)))return false;
  let prior=before??Infinity;
  for(const row of data.events){
    if(!positive(row?.seq)||row.seq>=prior||!positive(row.lastSeen)||
      !positive(row.detectedAt)||row.detectedAt>data.now||row.detectedAt-row.lastSeen<120000)return false;
    const end=row.recoveredAt;
    if(end===null){
      if(prior!==Infinity)return false;
    }else if(!positive(end)||end<row.detectedAt||end>data.now||end<=data.now-86400000)return false;
    prior=row.seq;
  }
  return data.nextBefore===null?(before!==null||data.total===data.events.length):
    data.events.length===10&&data.total>10&&data.nextBefore===prior;
}

async function openOutageHistory(id,trail=[]){
  const live=()=>pool&&canOperate()&&!document.hidden&&$('#warning').hidden&&
    activeToken===sessionStorage.getItem(tokenKey)&&executionId(id)&&pool.registeredNodes?.includes(id);
  if(!live())return toast('请先刷新并核对登记状态。');
  const owner=pool.user.id,hash=location.hash;
  const current=()=>area.isConnected&&editor.open&&live()&&pool.user.id===owner&&location.hash===hash;
  info('中断记录','<section id="ohHistory"><p role="status">正在读取心跳记录…</p></section>');
  const area=$('#ohHistory'),before=trail.at(-1)??null;
  const path='nodes/'+encodeURIComponent(id)+'/outages'+(before?'?before='+before:'');
  let data;
  try{
    data=await request(path);
    if(!current())return;
    if(!checkedOutagePage(data,id,before))throw Error();
  }catch(error){
    if(!current())return;
    area.innerHTML=`<p role="alert">${error.status===409?'记录范围已变化，请从最新记录重新查看。':'未能核对中断记录，请刷新后重试。'}</p>
      <button id="ohRetry" type="button">查看最新记录</button>`;
    $('#ohRetry').onclick=()=>{if(current())openOutageHistory(id);};
    return;
  }
  const {events,total,now,nextBefore}=data;
  const entries=events.map(({lastSeen,detectedAt,recoveredAt})=>{
    const still=recoveredAt===null;
    return `<li class="${still?'ohActive':''}">
      <div><strong>${still?'持续离线':'已恢复心跳'}</strong>
        <span>心跳间隔 ${elapsedLabel(recoveredAt??now,lastSeen)}</span></div>
      <dl><dt>中断前心跳</dt><dd>${esc(date(lastSeen))}</dd>
        <dt>发现中断</dt><dd>${esc(date(detectedAt))}</dd>
        <dt>恢复心跳</dt><dd>${still?'暂未收到':esc(date(recoveredAt))}</dd></dl>
    </li>`;
  }).join('');
  area.innerHTML=`<div class="ohHead"><div><strong>${esc(id)}</strong>
      <small>截至 ${esc(date(now))} · 共 ${total} 次</small></div>
      <button id="ohRefresh" type="button">${icon('refresh')}刷新</button></div>
    <p>这里记录持续离线和近 24 小时恢复的中断。心跳间隔从最后一次有效上报算起，不能据此判断 Mac 实际停机时长。</p>
    <div class="ohActions"><a href="#connections/${encodeURIComponent(id)}">接入诊断</a>
      <a href="#connections/?state=outages">离线巡检</a>
      ${findNode(id)?'<button class="simple" type="button" id="ohImpact">任务影响</button>':''}</div>
    ${events.length?`<ol>${entries}</ol>`:'<p role="status">本页暂无中断记录。未报到、短暂掉线和计划维护不产生新记录。</p>'}
    ${trail.length||nextBefore?`<div class="queuePager">
      ${trail.length?'<button id="ohPrevious" type="button">上一页</button>':''}
      <span>第 ${trail.length+1} 页</span>
      ${nextBefore?'<button id="ohNext" type="button">下一页</button>':''}</div>`:''}`;
  $('#ohRefresh').onclick=()=>{if(current())openOutageHistory(id);};
  if($('#ohNext'))$('#ohNext').onclick=()=>{if(current())openOutageHistory(id,[...trail,nextBefore]);};
  if($('#ohPrevious'))$('#ohPrevious').onclick=()=>{if(current())openOutageHistory(id,trail.slice(0,-1));};
  if($('#ohImpact'))$('#ohImpact').onclick=()=>{if(current())openImpact(id);};
  for(const link of area.querySelectorAll('a'))link.onclick=()=>editor.close();
  $('#ohRefresh').focus({preventScroll:true});
}
