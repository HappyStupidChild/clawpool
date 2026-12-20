'use strict';

// A job addresses a grant, never the identity of the Worker behind it.
// The same string may be a personal Agent grant and a different routing role.
const employeeIds=byRole=>pool.user[byRole?'roles':'agents']||[];
const employeeAllowed=(agent,byRole)=>employeeIds(byRole).includes(agent);
const employeeLabel=byRole=>byRole?'岗位':'智能体';
const employeeStatusNames={ready:'可接单',busy:'并发已满',offline:'暂不可接单',missing:'暂无匹配'};
function employeeTarget(agent,byRole){
  if(!agent||!employeeAllowed(agent,byRole))return;
  return pool.employeeTargets?.find(t=>t.agent===agent&&t.byRole===byRole);
}
function employeeChoices(){
  const indexed=new Map((pool.employeeTargets||[]).map(t=>[employeeKey(t),t]));
  return [false,true].flatMap(byRole=>employeeIds(byRole).map(agent=>{
    const key=employeeKey({agent,byRole});
    return indexed.get(key)??{agent,byRole,status:'unknown'};
  }));
}
const employeeKey=t=>(t.byRole?'role:':'agent:')+t.agent;
function employeeFields(modeName){
  return `<div class="epControls">
    <button class="epBrowse" type="button" aria-haspopup="dialog">
      <strong>${icon('searchIcon')}查找目标</strong><small></small>${icon('next')}
    </button>
    <label>派单方式<select name="${modeName}"></select></label>
    <label><span>${employeeLabel(false)}</span><select name="agent" required></select></label>
  </div>`;
}
function employeeHint(agent,byRole,scheduled,expired){
  const label=employeeLabel(byRole);
  const target=employeeTarget(agent,byRole);
  const status=!$('#warning').hidden?'stale':!agent?'choose':target?.status||'unknown';
  const tips={
    ready:['可接单',byRole?'系统会在部门内选择能承担该岗位的智能体。':'系统会在部门内为此智能体分配设备。'],
    busy:['并发已满','匹配的智能体正在工作，提交后可能需要排队。'],
    offline:['暂不可接单','设备可能已离线、暂停或正在维护，也请核对网关。'],
    missing:['暂无匹配','请联系管理员核对部门内的'+label+'配置。'],
    stale:['正在重连','当前授权和接单状态可能已变化。'],
    unknown:['状态待更新','请核对授权和当前接单情况。'],
    choose:['选择'+label,'请选择已获授权的'+label+'。']
  };
  let [title,tip]=tips[status]||tips.unknown;
  let style=status;
  if(expired){
    title='目标授权已变化';
    tip='请重新选择已获授权的岗位或智能体。';
    style='missing';
  }else if(!employeeIds(true).length&&!employeeIds(false).length){
    title='尚无授权';
    tip='请联系管理员为你分配岗位或智能体。';
    style='missing';
  }else if(['missing','offline'].includes(status)){
    tip+=scheduled?'触发时仍不可用将排队，30 分钟未领取会取消。':'现在提交会排队。';
  }else if(scheduled && status==='ready')tip='当前有可接单的设备，实际状态以计划触发时为准。';
  const full=!expired&&target?.name&&status!=='stale'?
    `<strong class="epName">${esc(target.name)}</strong><span class="epId">${label} · ${esc(agent)}</span>`+
      (target.description?`<span class="epAbout">${esc(target.description)}</span>`:''):
    agent?.length>10?`<span>${label} · ${esc(agent)}</span>`:'';
  return `<span class="epStatus ${esc(style)}">${icon(status==='ready'&&!expired?'check':'clock')}${esc(title)}
    <small>${esc(pool.user.department)}</small></span>${full}<span>${esc(tip)}</span>`;
}

function bindEmployeeTarget(container,note,draft,scheduled=false){
  const [mode,select]=container.querySelectorAll('select');
  const label=select.previousElementSibling;
  const browse=container.querySelector('.epBrowse'),summary=browse.querySelector('small');
  const has=byRole=>employeeIds(byRole).length>0;
  let current=draft?.byRole??(!has(false)&&has(true));
  let expired=!!draft?.agent&&!employeeAllowed(draft.agent,current);
  let initial=true,lastModes,lastOptions;
  note.classList.add('epHint');
  note.setAttribute('aria-live','polite');
  select.setAttribute('aria-describedby',note.id);
  function sync(){
    const previous=initial?draft?.agent:select.value;
    const requested=initial?current:mode.value==='role';
    if(previous&&!employeeAllowed(previous,current))expired=true;
    const byRole=has(requested)?requested:!has(false)&&has(true);
    const changed=byRole!==current;
    current=byRole;
    const both=has(true)&&has(false);
    const type=employeeLabel(byRole);
    const ids=employeeIds(byRole);
    mode.parentElement.hidden=!both;
    container.classList.toggle('epSingle',!both);
    const modes=[has(false)?option('agent','指定智能体'):'',has(true)?option('role','按岗位分配'):''].join('');
    if(lastModes!==modes){mode.innerHTML=modes;lastModes=modes;}
    if((mode.value==='role')!==byRole)mode.value=byRole?'role':'agent';
    label.textContent=type+(both?'':' · 已授权');
    const options=option('',ids.length?'请选择'+type:'暂无可选'+type)+selectItems(ids);
    // Do not replace a select's options on every heartbeat. Rebuilding closes
    // the native picker on some touch devices, even if the value is unchanged.
    if(lastOptions!==options){select.innerHTML=options;lastOptions=options;}
    const fresh=$('#warning').hidden;
    const choices=employeeChoices();
    const targets=new Map(choices.filter(t=>t.byRole===byRole).map(t=>[t.agent,t]));
    const ready=fresh?choices.filter(t=>t.status==='ready'):[];
    const direct=ready.filter(t=>!t.byRole).length,roles=ready.length-direct;
    // Update the text in place when a target becomes available. Dispatch always
    // submits the stable option value, even when the availability label changes.
    for(const [i,id] of ids.entries()){
      const target=targets.get(id);
      const status=fresh?employeeStatusNames[target.status]:'';
      const text=(fresh&&target.name?target.name+' · ':'')+id+(status?' · '+status:'');
      if(select.options[i+1].text!==text)select.options[i+1].text=text;
    }
    let next=!changed&&!expired&&ids.includes(previous)?previous:'';
    if(initial&&!scheduled&&!draft&&!expired){
      // A free role never silently replaces a direct grant. Leave the
      // target empty when only the other mode has a free slot.
      const candidates=ready.length?ready.filter(t=>t.byRole===byRole).map(t=>t.agent):ids;
      next=!byRole&&candidates.includes('main')?'main':candidates[0]||'';
    }
    if(select.value!==next)select.value=next;
    initial=false;
    const other=byRole?direct:roles;
    const help=other&&(!next||targets.get(next)?.status!=='ready')&&!(byRole?roles:direct);
    browse.disabled=!fresh||!choices.length;
    browse.classList.toggle('epSuggest',!!help);
    const counts=[has(false)&&('智能体 '+direct),has(true)&&('岗位 '+roles)].filter(Boolean);
    summary.textContent=!fresh?'正在重连':!choices.length?'尚无授权':help?
      '有 '+other+' 个'+employeeLabel(!byRole)+'可接单':ready.length?'可接单 · '+counts.join(' / '):'暂无可接单目标';
    update(note,employeeHint(next,current,scheduled,expired));
    if(targetPicker?.container===container)targetPicker.sync(choices);
  }
  browse.onclick=()=>openTargetPicker(container,scheduled,select.value,current,choice=>{
    // Switch types first. The IDs may be identical and share no routing rights.
    mode.value=choice.byRole?'role':'agent';
    sync();
    select.value=choice.agent;
    select.dispatchEvent(new Event('input',{bubbles:true}));
    select.dispatchEvent(new Event('change',{bubbles:true}));
    if(!scheduled){
      $('#templateStatus').textContent='';
      $('#formError').textContent='';
      syncReusePin();
    }
  });
  mode.onchange=sync;
  select.oninput=select.onchange=()=>{expired=false;sync();};
  sync();
  return {sync};
}

let employeeComposer=null;
function showEmployeeComposer(target){
  const original=form.elements.agent.closest('.pair');
  original.insertAdjacentHTML('afterend',employeeFields('byRole'));
  const section=original.nextElementSibling;
  original.remove();
  const note=$('#availability');
  const control=bindEmployeeTarget(section,note,target);
  employeeComposer={...control,reset(){
    if(targetPicker?.container===section)resetTargetPicker();
    section.replaceWith(original);
    note.classList.remove('epHint');
    note.replaceChildren();
  }};
}
function resetEmployeeComposer(){
  employeeComposer?.reset();
  employeeComposer=null;
}
