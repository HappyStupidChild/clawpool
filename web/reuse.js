'use strict';

// The detail contains the assembled instruction, including quoted material.
// Only the controller can recover the original text and ordered references.
let reuseRead=null,reuseDraft=null;
const reusePinPlaceholder='__reselect__';
const reuseId=value=>typeof value==='string'&&executionId(value);
const reuseCount=n=>Number.isSafeInteger(n)&&n>=0;
function reuseDetail(j){
  if(!canOperate()&&role()!=='employee')return '';
  const origin=reuseId(j.copiedFrom)?`<small id="reuseOrigin">原任务 ID <span>${esc(j.copiedFrom)}</span></small>`:'';
  if(j.reuseUnavailable==='legacy')return origin+
    '<p id="reuseUnavailable">旧记录无法单独还原原始指令。请新建任务并重新选择资料。</p>';
  if(j.reusable!==true||!['succeeded','failed','cancelled'].includes(j.status)||
    j.scheduleId||j.workflowId||j.appId||j.resolution||j.progress?.resolvedAt!=null||
    !reuseId(j.id)||!reuseId(j.agent)||!reuseCount(j.updatedAt)||!reuseCount(j.attempts))return origin;
  return `<div class="reuseEntry">
      <button type="button" data-reuse data-id="${esc(j.id)}" data-updated="${j.updatedAt}" data-attempts="${j.attempts}"
        data-agent="${esc(j.agent)}" data-role="${!!j.byRole}">${icon('copy')}编辑为新任务</button>
      ${origin||'<small>填入新建表单，核对后再提交</small>'}
    </div><p class="error" id="reuseError" role="alert"></p>`;
}

function reuseIdentity(){
  return {owner:pool.user.id,access:role(),token:activeToken};
}
function reuseCurrent(identity){
  return pool?.user?.id===identity.owner&&role()===identity.access&&activeToken===identity.token&&
    sessionStorage.getItem(tokenKey)===identity.token&&!document.hidden&&$('#warning').hidden&&
    (canOperate()||role()==='employee');
}
function releaseReuseRead(){
  if(reuseRead?.button){
    reuseRead.button.disabled=false;
    reuseRead.button.removeAttribute('aria-busy');
    if(reuseRead.button.isConnected&&$('#reuseError')?.textContent==='正在核对派单目标和资料…')$('#reuseError').textContent='';
  }
  reuseRead=null;
}
function resetReuse(){
  releaseReuseRead();
  if(!reuseDraft)return;
  reuseDraft=null;
  resetPreflight();
  $('#templates').close();
  $('#templateFields').replaceChildren();
  $('#composer').close();
  resetEmployeeComposer();
  const note=$('#reuseNote');
  note.replaceChildren();
  note.hidden=true;
  $('#composerTitle').textContent='新建任务';
  delete form.dataset.reusing;
  delete form.dataset.requestId;
  form.elements.pin.setCustomValidity('');
  form.elements.pin.replaceChildren();
  form.reset();
  $('#jobPreflight').disabled=false;
  $('#formError').textContent='';
  $('#availability').replaceChildren();
  $('#knowledgePicker').replaceChildren();
  $('#knowledgePicker').hidden=true;
  syncKnowledgeBudget();
}

function validateReuse(d,source){
  return d.id===source.id&&d.updatedAt===source.updatedAt&&d.attempts===source.attempts&&validComposerDraft(d);
}
function validComposerDraft(d,unfinished=false){
  if(!(unfinished&&d.agent===''||reuseId(d.agent))||typeof d.byRole!=='boolean'||typeof d.targetAllowed!=='boolean'||
    typeof d.prompt!=='string'||!d.prompt.trim()||d.prompt.length>16000||d.prompt.includes('\0')||!d.prompt.isWellFormed()||
    !Array.isArray(d.knowledge)||!reuseCount(d.missing)||d.knowledge.length+d.missing>3||
    !d.knowledge.every(f=>reuseId(f.id)&&typeof f.name==='string'&&typeof f.department==='string'&&
      ((!Object.hasOwn(f,'start')&&!Object.hasOwn(f,'end'))||
        libHasRange(f)&&d.knowledge.filter(other=>other.id===f.id).length===1)))return false;
  if(role()==='employee')return !['pin','tag','skill','desktop','pinAvailable','priority','timeoutSec'].some(k=>Object.hasOwn(d,k));
  return (d.targetAllowed||unfinished&&!d.agent)&&typeof d.desktop==='boolean'&&typeof d.pinAvailable==='boolean'&&
    (d.pin===''||reuseId(d.pin))&&(d.tag===''||reuseId(d.tag))&&typeof d.skill==='string'&&
    (d.skill===''||/^[a-zA-Z0-9][\w.-]{0,99}$/.test(d.skill)&&!d.skill.includes('..'))&&
    reuseCount(d.priority)&&d.priority<=9&&reuseCount(d.timeoutSec)&&d.timeoutSec>=30&&d.timeoutSec<=3600;
}

async function readReuse(source,button=null){
  if(!reuseId(source.id)||reuseRead||submitting||$('#composer').open)return;
  const identity=reuseIdentity();
  if(!reuseCurrent(identity))return;
  const detail=$('#detail'),target=selected,hash=location.hash;
  const ticket=reuseRead={button};
  const current=()=>reuseRead===ticket&&reuseCurrent(identity)&&location.hash===hash&&
    !submitting&&!$('#composer').open&&(!button||detail.open&&button.isConnected&&selected===target&&
      target?.id===source.id&&(!document.activeElement.closest('dialog')||detail.contains(document.activeElement)));
  if(button){
    button.disabled=true;
    button.setAttribute('aria-busy','true');
    $('#reuseError').textContent='正在核对派单目标和资料…';
  }
  try{
    const data=await request('jobs/'+encodeURIComponent(source.id)+'/draft');
    if(!current())return;
    if(!validateReuse(data,source)||button&&(data.agent!==button.dataset.agent||String(data.byRole)!==button.dataset.role))throw Error();
    data.knowledge=[...new Map(data.knowledge.map(f=>[f.id,f])).values()];
    return data;
  }catch(error){
    if(button&&current())$('#reuseError').textContent=[403,404,409].includes(error.status)?
      '该任务已变化或不可复用，请重新打开详情核对。':'无法核对原任务，请检查连接后重试。';
  }finally{
    if(reuseRead===ticket)releaseReuseRead();
  }
}

function composeReuse(draft){
  const target={agent:draft.targetAllowed?draft.agent:'',byRole:draft.byRole};
  return compose('','',target,draft);
}
function fillReuse(d){
  const f=form.elements,personal=role()==='employee';
  const mustChoose=personal&&(!d.targetAllowed||!employeeAllowed(d.agent,d.byRole));
  const copyOf={id:d.id,updatedAt:d.updatedAt,attempts:d.attempts};
  reuseDraft={...reuseIdentity(),copyOf,missing:d.missing,unavailable:d.pinAvailable===false?d.pin:''};
  form.dataset.reusing='1';
  $('#composerTitle').textContent='编辑为新任务';
  const note=$('#reuseNote');
  note.hidden=false;
  note.innerHTML=`<div class="reuseSource">${icon('copy')}<strong>原任务</strong><span>${esc(d.id)}</span></div>
    <p>提交后将独立执行，请先核对原操作和引用资料。${personal?'':'默认执行 1 次，已关闭自动重试与失联重派。'}</p>
    ${mustChoose?'<p class="reuseWarn" id="reuseTargetNotice">原目标授权已变化，请重新选择岗位或智能体。</p>':''}
    ${personal?'':'<p hidden class="reuseWarn" id="reusePinNotice"></p>'}
    ${d.missing?`<div class="reuseMissing"><strong>${d.missing} 份原引用资料已失效或无权访问，未带入。</strong>
      <label class="tick"><input id="reuseConfirm" type="checkbox" required>我已核对资料，确认使用当前选择</label></div>`:''}`;
  f.prompt.value=d.prompt;
  f.maxAttempts.value='1';
  f.safeToReplay.checked=false;
  if(personal)return;
  f.byRole.value=d.byRole?'role':'agent';
  f.agent.value=d.agent;
  f.tag.value=d.tag;
  f.skill.value=d.skill;
  f.desktop.checked=d.desktop;
  f.priority.value=d.priority;
  f.timeoutSec.value=d.timeoutSec;
  $('#scheduling').open=!!(d.skill||d.desktop||d.priority||d.timeoutSec!==300);
  syncReusePin(d.pin);
  routeSuggestions();
}

function syncReusePin(initial){
  if(!reuseDraft)return;
  if(reuseDraft.access==='employee'){
    const note=$('#reuseTargetNotice');
    if(note)note.hidden=!!form.elements.agent.value;
    return;
  }
  syncSavedPin(reuseDraft,$('#reusePinNotice'),initial);
}
function syncSavedPin(source,notice,initial){
  const pin=form.elements.pin;
  const wanted=initial??pin.value;
  if(source.roster!==pool.registeredNodes){
    const ids=new Set(pool.registeredNodes);
    source.roster=pool.registeredNodes;
    source.available=new Set(pool.nodes.filter(n=>ids.has(n.id)&&n.id!==source.unavailable).map(n=>n.id));
    for(const opt of pin.options)if(opt.value)opt.disabled=!source.available.has(opt.value);
  }
  if(wanted===reusePinPlaceholder)return;
  if(wanted&&!source.available?.has(wanted)){
    if(!pin.querySelector('[data-reselect]')){
      const placeholder=new Option('请重新选择执行节点',reusePinPlaceholder);
      placeholder.dataset.reselect='1';
      placeholder.disabled=true;
      pin.prepend(placeholder);
    }
    pin.value=reusePinPlaceholder;
    notice.hidden=false;
    notice.textContent='原指定设备 '+wanted+' 已不可用，请重新选择执行节点或明确选择自动调度。';
    pin.setCustomValidity('请选择执行节点或自动调度。');
  }else{
    if(initial!==undefined)pin.value=wanted;
    pin.setCustomValidity('');
    notice.hidden=true;
  }
  $('#jobPreflight').disabled=pin.value===reusePinPlaceholder;
}
function checkReuse(){
  if(!reuseDraft)return true;
  if(!reuseCurrent(reuseDraft)){
    $('#formError').textContent='请恢复连接并重新核对原任务。';
    return false;
  }
  syncReusePin();
  if(form.elements.pin.value===reusePinPlaceholder){
    form.elements.pin.reportValidity();
    return false;
  }
  if(reuseDraft.missing&&!$('#reuseConfirm')?.checked){
    $('#reuseConfirm')?.reportValidity();
    return false;
  }
  return true;
}
function attachReuse(job){
  if(!reuseDraft)return;
  job.copyOf={...reuseDraft.copyOf};
  if(reuseDraft.missing)job.acknowledgeMissing=reuseDraft.missing;
}

function initializeReuse(){
  const detail=$('#detail');
  detail.addEventListener('close',()=>{if(!detail.open&&reuseRead?.button)releaseReuseRead();});
  detail.addEventListener('click',async event=>{
    const button=event.target.closest('[data-reuse]');
    if(!button||!pool||!detail.open||reuseRead||submitting||selected?.id!==button.dataset.id)return;
    if(!$('#warning').hidden){
      $('#reuseError').textContent='连接中断，请恢复网络后重试。';
      return;
    }
    if(!receipts.mayCompose()){
      $('#reuseError').textContent='请先关闭详情，核对上一次提交的回执。';
      return;
    }
    const target=selected;
    const {id,updated,attempts}=button.dataset;
    const draft=await readReuse({id,updatedAt:Number(updated),attempts:Number(attempts)},button);
    if(!draft||!detail.open||selected!==target||!button.isConnected||document.hidden||!$('#warning').hidden)return;
    clearScopedDetail();
    composeReuse(draft);
  });
  document.addEventListener('visibilitychange',()=>{if(document.hidden)resetReuse();});
  window.addEventListener('pagehide',resetReuse);
  window.addEventListener('storage',event=>{if(!event.key||event.key===tokenKey)resetReuse();});
}
