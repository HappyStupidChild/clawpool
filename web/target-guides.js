'use strict';

function targetGuidesEntry(){
  return isAdmin()?`<button type="button" class="adLink" data-action="targetGuides" aria-haspopup="dialog">
    ${icon('file')}派单说明</button>`:'';
}

// The dialog owns its snapshot. Dashboard polling must never replace a draft,
// silently change its department, or advance the revision being edited.
let targetGuidesSession=null;
function resetTargetGuides(){
  const old=targetGuidesSession;
  targetGuidesSession=null;
  old?.abort();
}

function openTargetGuides(){
  if(!pool||!isAdmin()||page!=='users'||document.hidden||targetGuidesSession)return;
  if(!$('#warning').hidden)return toast('正在重连，恢复后请重新打开派单说明。');
  const owner=pool.user.id,credential=activeToken;
  const session=targetGuidesSession=new AbortController(),{signal}=session;
  const dialog=document.createElement('dialog');
  dialog.id='targetGuides';
  dialog.setAttribute('aria-labelledby','tgTitle');
  dialog.innerHTML=`<div class="dialogHead">
      <h2 id="tgTitle">派单说明</h2>
      <button id="tgRefresh" type="button" class="simple">${icon('refresh')}刷新</button>
      <button id="tgClose" type="button" class="simple" aria-label="关闭派单说明" autofocus>${icon('x')}</button>
    </div>
    <p id="tgStatus" role="status" aria-atomic="true" hidden></p>
    <div id="tgBody"></div>`;
  document.body.append(dialog);
  const get=id=>dialog.querySelector('#tg'+id);
  const body=get('Body'),status=get('Status'),reload=get('Refresh');
  const live=()=>!signal.aborted&&dialog.open&&!document.hidden&&page==='users'&&pool?.user.id===owner&&
    isAdmin()&&$('#warning').hidden&&activeToken===credential&&credential===sessionStorage.getItem(tokenKey);
  const close=()=>{if(targetGuidesSession===session)resetTargetGuides();};
  signal.addEventListener('abort',()=>{
    if(dialog.open)dialog.close();
    dialog.replaceChildren();
    dialog.remove();
  },{once:true});
  dialog.onclose=close;
  get('Close').onclick=close;
  document.addEventListener('visibilitychange',()=>{if(document.hidden)close();},{signal});
  window.addEventListener('pagehide',close,{signal});
  window.addEventListener('offline',close,{signal});
  window.addEventListener('storage',e=>{if(e.key===tokenKey||e.key===null)close();},{signal});

  const filters={all:'全部目标',agent:'智能体',role:'岗位',named:'已填写',unnamed:'未填写'};
  const endpoint='users/target-guides/';
  let query={department:'',q:'',filter:'all',page:1},snapshot=null,busy=false;
  function message(text='',warning=false){
    status.hidden=!text;
    status.textContent=text;
    status.classList.toggle('tgWarning',warning);
  }
  function lock(value){
    busy=value;
    body.inert=reload.disabled=value;
    body.setAttribute('aria-busy',String(value));
  }
  const safe=value=>value.isWellFormed()&&executionSafe(value)&&
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|[^\s@]+@[^\s@]+\.[^\s@]+/u.test(value);
  const field=(v,max)=>typeof v==='string'&&v.length<=max&&v.trim()===v&&v.isWellFormed()&&
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(v);
  const validRow=item=>item&&typeof item.agent==='string'&&portalId.test(item.agent)&&
    typeof item.byRole==='boolean'&&typeof item.active==='boolean'&&
    Number.isSafeInteger(item.revision)&&item.revision>=0&&
    field(item.name,32)&&field(item.description,100)&&
    (item.name?item.revision>0:!item.description);
  function validList(data,input){
    if(!data||!Array.isArray(data.departments)||!data.departments.every(v=>typeof v==='string'&&v.length>0&&
      v.length<=64&&v.trim()===v&&v.isWellFormed()&&!/[\x00-\x1f\x7f]/.test(v))||
      new Set(data.departments).size!==data.departments.length||
      data.department!==(data.departments.length?input.department||data.departments[0]:'')||
      !Number.isSafeInteger(data.total)||data.total<0||data.page!==input.page||
      !Array.isArray(data.items)||data.items.length!==Math.min(20,Math.max(0,data.total-(input.page-1)*20)))return false;
    if(data.total&&!data.departments.includes(data.department))return false;
    const {filter}=input,q=input.q.trim().toLowerCase();
    return data.items.every(row=>validRow(row)&&(row.active||row.name)&&
      (filter!=='agent'||!row.byRole)&&(filter!=='role'||row.byRole)&&
      (filter!=='named'||row.name)&&(filter!=='unnamed'||!row.name)&&
      [row.agent,row.name,row.description].some(value=>value.toLowerCase().includes(q)))&&
      new Set(data.items.map(row=>row.byRole+'/'+row.agent)).size===data.items.length;
  }
  async function load(input,notice='',warn=false){
    if(!live()||busy)return;
    lock(true);
    query=input;
    snapshot=null;
    body.replaceChildren();
    reload.hidden=false;
    get('Title').textContent='派单说明';
    message('正在核对派单目标…');
    dialog.scrollTop=0;
    try{
      const data=await request(endpoint+'list',input);
      if(!live())return;
      if(!validList(data,input))throw Error();
      // Clearing the last item on a filtered page can shrink the result set.
      const lastPage=Math.max(1,Math.ceil(data.total/20));
      if(input.page>lastPage){
        lock(false);
        return load({...input,page:lastPage},notice,warn);
      }
      query={...input,department:data.department};
      snapshot=data;
      showList();
      message(notice,warn);
    }catch(e){
      if(!live())return;
      const text=e.status===400?'请核对查询条件，勿输入凭据或邮箱。':'暂时无法读取派单说明，请稍后刷新。';
      message([notice,text].filter(Boolean).join(' '),true);
      body.innerHTML='<button type="button" id="tgRestart">重新选择部门</button>';
      get('Restart').onclick=()=>load({department:'',q:'',filter:'all',page:1});
    }finally{if(live()&&query.page===input.page)lock(false);}
  }
  reload.onclick=()=>load(query);

  const badge=byRole=>`<span class="tgType${byRole?' tgRole':''}">${icon(byRole?'people':'agentsIcon')}${employeeLabel(byRole)}</span>`;
  function showList(){
    const {department,departments,total,items}=snapshot;
    const removed=department&&!departments.includes(department);
    const pageCount=Math.max(1,Math.ceil(total/20));
    const summary=total?'共 '+total+' 项':'暂无目标';
    const emptyTip=!departments.length?'还没有部门。请先为 Mac 或员工设置部门。':
      removed?'该部门已没有关联目标，请切换部门。':
      query.q||query.filter!=='all'?'没有匹配的目标，请调整筛选条件。':'本部门尚无可设置的智能体或岗位。';
    get('Title').textContent='派单说明';
    reload.hidden=false;
    message();
    body.innerHTML=`<p class="tgIntro">为部门内的智能体和岗位标注用途。同名的智能体与岗位可分别设置。${pool.demo?'演示修改仅保留至重启。':''}</p>
      <form id="tgFind" role="search" autocomplete="off">
        <label>所属部门<select id="tgDepartment"${!departments.length?' disabled':''}>
          ${!departments.length?option('','暂无部门'):removed?option(department,department+' · 已移除'):''}${selectItems(departments)}
        </select></label>
        <label>筛选<select id="tgFilter">${options(filters)}</select></label>
        <label class="tgQuery">查找目标<span>${icon('searchIcon')}<input id="tgQ" type="search" maxlength="120" spellcheck="false"
          autocapitalize="off" placeholder="ID、名称或说明" value="${esc(query.q)}"></span></label>
        <button id="tgSearch" class="primary" type="submit">搜索</button>
      </form>
      <div class="tgSummary"><strong>${esc(department||'派单目标')}</strong><span>${summary}</span></div>
      <div id="tgRows">${items.map((row,i)=>{
        const caption=!row.active?'查看':row.name?'编辑':'添加说明';
        return `<article class="tgRow" data-agent="${esc(row.agent)}" data-role="${row.byRole}">
          <div class="tgIdentity">${badge(row.byRole)}<code>${esc(row.agent)}</code></div>
          <div class="tgCopy">
            ${row.name?`<strong>${esc(row.name)}</strong>`:'<span class="tgMuted">未填写</span>'}
            ${row.description?`<p>${esc(row.description)}</p>`:''}
            ${row.active?'':'<small>已无关联，仅可清除</small>'}
          </div>
          <button type="button" data-tg="edit" class="simple" data-index="${i}"
            aria-label="${caption} · ${employeeLabel(row.byRole)} ${esc(row.agent)}">${caption}${icon('next')}</button>
        </article>`;
      }).join('')||`<p class="tgEmpty">${emptyTip}</p>`}</div>
      <div class="tgPages"${pageCount===1?' hidden':''}>
        <button type="button" id="tgPrev"${query.page===1?' disabled':''}>上一页</button>
        <span>第 ${query.page} / ${pageCount} 页</span>
        <button type="button" id="tgNext"${query.page===pageCount?' disabled':''}>下一页</button>
      </div>`;
    get('Department').value=department;
    get('Filter').value=query.filter;
    function search(){
      const q=get('Q').value.trim();
      if(!safe(q)){
        get('Department').value=department;
        get('Filter').value=query.filter;
        message('请使用单行关键词，勿输入凭据或邮箱。',true);
        get('Q').focus();
        return;
      }
      void load({department:get('Department').value,q,filter:get('Filter').value,page:1});
    }
    get('Find').onsubmit=e=>{e.preventDefault();search();};
    get('Department').onchange=get('Filter').onchange=search;
    get('Prev').onclick=()=>load({...query,page:query.page-1});
    get('Next').onclick=()=>load({...query,page:query.page+1});
    get('Rows').onclick=e=>{
      const button=e.target.closest('[data-tg=edit]');
      if(button&&!busy&&live())edit(items[+button.dataset.index],button.dataset.index);
    };
    dialog.scrollTop=0;
  }

  function edit(row,index){
    const department=snapshot.department;
    const title=employeeLabel(row.byRole)+' '+row.agent;
    const previous=dialog.scrollTop;
    reload.hidden=true;
    get('Title').textContent=row.active?(row.name?'编辑派单说明':'添加派单说明'):'查看派单说明';
    message();
    body.innerHTML=`<form id="tgEdit" autocomplete="off">
      <div class="tgTarget"><strong>${esc(department)}</strong>
        <div class="tgIdentity">${badge(row.byRole)}<code>${esc(row.agent)}</code></div>
      </div>
      <p class="tgIntro">${row.active?'仅本部门获此目标授权的员工可见。说明不会改变授权或派单方式，也不会发送给模型。':'目前没有关联设备或员工授权，仅可清除原说明。'}</p>
      <label><span>业务名称 <small>必填 · 最多 32 字</small></span>
        <input id="tgName" maxlength="32" required placeholder="例如，周报整理" value="${esc(row.name)}"></label>
      <label><span>使用说明 <small>选填 · 最多 100 字</small></span>
        <input id="tgDescription" maxlength="100" placeholder="简述适用场景和所需资料" value="${esc(row.description)}"></label>
      <div id="tgPreview" hidden><small>${row.active?'员工所见':'原派单说明'}</small>
        <strong></strong><p>${esc(employeeLabel(row.byRole)+' · '+row.agent)}</p><p></p>
      </div>
      <p class="tgHelp">请勿填写密码、令牌、邮箱或内部敏感信息。${pool.demo?'演示修改仅保留至重启。':''}</p>
      <div class="dialogFoot">
        <button type="button" id="tgClear" class="simple"${row.name?'':' hidden'}>清除说明</button>
        <button type="button" id="tgBack">返回列表</button>
        <button type="submit" id="tgSave" class="primary"${row.active?'':' hidden'}>保存说明</button>
      </div>
    </form>`;
    const name=get('Name'),description=get('Description'),submit=get('Save');
    name.disabled=description.disabled=!row.active;
    const changed=()=>name.value.trim()!==row.name||description.value.trim()!==row.description;
    const preview=get('Preview');
    const sync=()=>{
      const title=name.value.trim(),detail=description.value.trim();
      submit.disabled=!row.active||!title||!changed();
      preview.hidden=!title||!safe(title)||!safe(detail);
      preview.querySelector('strong').textContent=preview.hidden?'':title;
      preview.lastElementChild.textContent=preview.hidden?'':detail;
      preview.lastElementChild.hidden=!detail;
    };
    get('Edit').oninput=sync;
    sync();
    get('Edit').onsubmit=e=>{e.preventDefault();if(!submit.disabled)void save(false);};
    get('Clear').onclick=()=>{
      if(row.name&&live()&&!busy&&confirm('清除「'+department+'」中「'+title+'」的派单说明？员工仍可使用原有派单权限。'))void save(true);
    };
    get('Back').onclick=()=>{
      if(busy||!live()||(changed()&&!confirm('放弃本次修改并返回列表？')))return;
      showList();
      dialog.scrollTop=previous;
      body.querySelector('[data-index="'+index+'"]')?.focus({preventScroll:true});
    };
    dialog.scrollTop=0;
    get('Title').tabIndex=-1;
    get('Title').focus({preventScroll:true});

    async function save(clear){
      if(busy||!live()||(!clear&&!row.active))return;
      const input={department,agent:row.agent,byRole:row.byRole,revision:row.revision,
        name:clear?'':name.value.trim(),description:clear?'':description.value.trim()};
      if(!clear&&(!input.name||!safe(input.name)||!safe(input.description)||input.name.length>32||input.description.length>100)){
        message('请核对名称和使用说明，勿输入凭据、邮箱或换行。',true);
        dialog.scrollTop=0;
        return;
      }
      lock(true);
      message('正在保存…');
      dialog.scrollTop=0;
      let notice=clear?'派单说明已清除。':'派单说明已保存。',warning=false;
      try{
        const result=await request(endpoint+'save',input);
        if(!live())return;
        if(!validRow(result)||result.department!==department||result.agent!==row.agent||
          result.byRole!==row.byRole||result.revision!==row.revision+1||
          result.name!==input.name||result.description!==input.description)throw Error();
      }catch(e){
        if(!live())return;
        if(e.status===400){
          lock(false);
          message('请核对名称和说明的长度、格式及敏感内容。',true);
          return;
        }
        warning=true;
        notice=e.status===409?'派单说明或关联目标已变化，请核对最新记录。':'未能确认提交结果，请核对最新记录，避免重复保存。';
      }
      if(!live())return;
      lock(false);
      // A lost acknowledgement can mean the original write succeeded. Reload
      // only the list. Never replay a write or reuse a stale revision.
      await load(query,notice,warning);
    }
  }
  dialog.showModal();
  void load(query);
}
