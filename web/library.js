'use strict';

// One search implementation for the library and the composer's temporary
// selection. Search terms and snippets belong to their own open view only.
let librarySession=null,pickSession=null,referenceSession=null,knowledgeSession=null;
const libNumber=n=>n.toLocaleString('zh-CN');
const libCount=n=>Number.isSafeInteger(n)&&n>=0;
const libId=id=>typeof id==='string'&&executionId(id);
const libKinds={file:'共享文件',knowledge:'知识资料'};
const libMatches={name:'文件名命中',excerpt:'命中在引用范围内',outside:'命中在引用范围外'};
const libLower=s=>s.replace(/[A-Z]/g,c=>c.toLowerCase());
const libPreviewButton='<button type="button" class="libPreview">预览引用</button>';
function libIdentity(){
  return {owner:pool.user.id,role:role(),department:pool.user.department,token:activeToken};
}
function libAllowed(identity){
  return pool?.user?.id===identity.owner&&role()===identity.role&&pool.user.department===identity.department&&
    canOpen('files')&&activeToken===identity.token&&sessionStorage.getItem(tokenKey)===identity.token;
}
function libOnline(){return !document.hidden&&$('#warning').hidden;}
function libVisible(f,identity){
  return libId(f.id)&&typeof f.name==='string'&&!!f.name&&typeof f.department==='string'&&
    typeof f.owner==='string'&&libCount(f.createdAt)&&(identity.role!=='employee'||f.department===identity.department);
}
function libValid(data,query,identity){
  const {items,total,limit,offset,usage}=data;
  const q=libLower(query.q);
  return limit===20&&offset===query.offset&&libCount(total)&&[usage.used,usage.limit,usage.count].every(libCount)&&
    usage.limit>0&&Array.isArray(items)&&items.length===Math.min(limit,Math.max(0,total-offset))&&
    items.every(f=>libVisible(f,identity)&&libCount(f.size)&&typeof f.type==='string'&&
      !Object.hasOwn(f,'data')&&!Object.hasOwn(f,'plain')&&!Object.hasOwn(f,'start')&&!Object.hasOwn(f,'end')&&
      ['knowledge','file'].includes(f.kind)&&
      (!query.mine||f.owner===identity.owner)&&(!query.kind||f.kind===query.kind)&&
      (query.mode==='content'?typeof f.snippet==='string'&&Object.hasOwn(libMatches,f.match)&&
        libLower(f.snippet).includes(q):!Object.hasOwn(f,'snippet')&&!Object.hasOwn(f,'match')&&
        [f.name,f.department,f.id,f.owner].some(v=>libLower(v).includes(q))))&&
    new Set(items.map(f=>f.id)).size===items.length;
}
// The editor keeps only metadata. No query or citation text belongs in a draft.
function libHasRange({start,end}){
  return libCount(start)&&libCount(end)&&start<end&&end-start<=4000&&end<=512*1024;
}
function libMetadata({id,name,department,owner,createdAt,match,start,end}){
  return {id,name,department,owner,createdAt,...(match==='outside'?{match}:{}),
    ...(libHasRange({start,end})?{start,end}:{})};
}
function libReference({id,start,end}){
  return libHasRange({start,end})?{id,start,end}:id;
}
function selectedKnowledge(){
  return knowledgeSession?.chosen().map(libReference)??[];
}
function libDefault({start,end,...file}){
  return file;
}
function libRangeData(f){
  return libHasRange(f)?` data-start="${f.start}" data-end="${f.end}"`:'';
}
function libRange(f){
  return `<small class="libRange" title="按 UTF-16 代码单元计算">指定片段 · 第 ${f.start+1}–${f.end} 位</small>`;
}
function libDefaultButton(f){
  return libHasRange(f)?'<button type="button" class="libDefault">改回默认</button>':'';
}
function libCaution(f){
  if(libHasRange(f))return libRange(f);
  return f.match==='outside'?'<small class="libOutside">命中在引用范围外</small>':'';
}
function libKey(f){
  return `<small class="libKey" title="${esc(f.id)}">ID ${esc(f.id.slice(0,8))}</small>`;
}
function libScope(){
  return role()==='employee'?esc(pool.user.department)+' · 资料库':'全部部门资料';
}
function libQuery(prefix){
  const pick=prefix==='pick';
  return `<form class="libQuery" id="${prefix}Form" autocomplete="off">
    <label class="libFind">${icon('searchIcon')}<input id="${prefix}Q" type="search" aria-label="资料关键词"
      spellcheck="false" enterkeyhint="search" autocorrect="off" autocapitalize="none" placeholder="文件名、部门、上传者或 ID"></label>
    <select id="${prefix}Mode" aria-label="检索方式">${options({metadata:'文件信息',content:'知识正文'})}</select>
    ${pick?'':`<select id="libKind" aria-label="资料类型">${option('','全部类型')}${options(libKinds)}</select>`}
    <label class="tick"><input id="${prefix}Mine" type="checkbox">我的上传</label>
    <button type="submit" class="primary" id="${prefix}Submit">查询</button>
    <button type="button" class="simple" id="${prefix}Clear">重置</button>
    <small class="libHelp" hidden id="${prefix}Help">按知识正文和文件名检索。长文默认只引用开头，可在正文命中处选择其他片段。</small>
  </form>`;
}
function libUsage({used,limit,count}){
  return `<div><span>我的上传空间</span><small>${libNumber(count)} 份</small></div>
    <progress value="${used}" max="${limit}" aria-label="我的上传空间已用容量"></progress>
    <div><strong>${formatSize(used)}</strong><small>共 ${formatSize(limit)} · ${used>limit?'超出 '+formatSize(used-limit):'剩余 '+formatSize(limit-used)}</small></div>`;
}
function libHighlight(text,q){
  const i=libLower(text).indexOf(libLower(q));
  if(!q||i<0)return esc(text);
  return esc(text.slice(0,i))+'<mark>'+esc(text.slice(i,i+q.length))+'</mark>'+esc(text.slice(i+q.length));
}
function libRow(f,q,pick){
  const doc=f.kind==='knowledge';
  const buttons=pick?'<button type="button" class="libToggle"></button>':
    (doc?action('cite',f.id,'引用到任务'):'')+action('download',f.id,'下载')+
    (isAdmin()||f.owner===pool.user.id?action('deleteFile',f.id,'删除'):'');
  return `<article class="libRow" data-id="${esc(f.id)}" data-match="${esc(f.match)}" data-kind="${f.kind}">
    <div class="libDoc">
      <span class="libSymbol">${icon(doc?'jobs':'file')}</span>
      <div><strong>${libHighlight(f.name,q)}</strong>
        <div class="libMeta"><span>${libKinds[f.kind]}</span><span>${formatSize(f.size)}</span>${libKey(f)}</div>
      </div>
    </div>
    <div class="libInfo"><span>${esc(f.department||'未分配部门')} · ${esc(f.owner)}</span>
      <small>${esc(date(f.createdAt))}</small>
    </div>
    ${f.match?`<div class="libSnippet"><div><b>${libMatches[f.match]}</b>${libHighlight(f.snippet,q)}</div>${f.match==='name'?'':'<button type="button" class="libPassage">选取片段</button>'}</div>`:''}
    <div class="libActions">${doc?libPreviewButton:''}${buttons}</div>
  </article>`;
}
function libRecords(data,q,prefix){
  const {offset,total,limit,items}=data,pick=prefix==='pick';
  const pages=Math.ceil(total/limit),number=Math.floor(offset/limit)+1;
  return `<div id="${prefix}Caption" class="libCaption">
    <h2>${pick?'知识资料':'资料列表'} <small role="status">共 ${libNumber(total)} 份</small></h2>
    <div><small>最近上传优先</small>${pick?'':`<button type="button" id="libRefresh" class="simple">${icon('refresh')}重查本页</button>`}</div>
  </div>
  <div id="${prefix}Rows" class="libRows">${items.length?items.map(f=>libRow(f,q,pick)).join(''):
    empty('没有符合条件的资料。请调整检索方式或关键词。')}</div>
  ${pages>1?`<div class="libPager">
    <button type="button" id="${prefix}Prev" ${number===1?'disabled':''}>上一页</button>
    <span>第 ${number} / ${pages} 页</span>
    <button type="button" id="${prefix}Next" ${number===pages?'disabled':''}>下一页</button>
  </div>`:''}`;
}

function librarySearch(root,pick=false){
  const prefix=pick?'pick':'lib';
  const identity=libIdentity(),get=id=>root.querySelector('#'+prefix+id);
  const form=get('Form'),q=get('Q'),mode=get('Mode'),kind=get('Kind'),mine=get('Mine');
  const results=get('Results'),usage=get('Usage');
  let offset=0,revision=0,snapshot=null,dirty=false,resume=false,disposed=false;
  const attached=()=>!disposed&&root.isConnected&&libAllowed(identity)&&
    (pick?root.open&&$('#composer').open:page==='files');
  const current=()=>attached()&&libOnline();
  const find=id=>snapshot?.items.find(f=>f.id===id);
  const downloads=new Set();
  function notice(message,error=false){
    if(passageSession?.root===root)closePassage();
    snapshot=null;
    if(usage&&error)usage.replaceChildren();
    results.innerHTML=error?`<div class="libNotice" role="alert" id="${prefix}Error"><span>${esc(message)}</span>
      <button type="button" id="${prefix}Retry">重新查询</button></div>`:empty(esc(message));
  }
  function syncMode(){
    const content=mode.value==='content';
    if(kind){
      if(content&&!kind.disabled){kind.dataset.previous=kind.value;kind.value='knowledge';}
      if(!content&&kind.disabled)kind.value=kind.dataset.previous||'';
      kind.disabled=content;
    }
    get('Help').hidden=!content;
    q.placeholder=content?'输入正文或文件名关键词':'文件名、部门、上传者或 ID';
  }
  function edit(){
    revision++;
    dirty=true;
    syncMode();
    notice('条件已修改，请点击查询。');
  }
  function clear(){
    revision++;
    if(kind)kind.disabled=false;
    form.reset();
    offset=0;
    dirty=false;
    syncMode();
    notice('正在读取资料…');
  }
  function suspend(){
    clear();
    resume=true;
    notice('恢复连接或返回页面后重新读取资料。',true);
  }
  function dispose(){
    disposed=true;
    revision++;
    snapshot=null;
    q.value='';
    root.replaceChildren();
    root.remove();
  }
  function refresh(explicit){
    if(current()&&!dirty&&(explicit||resume))return read(offset);
  }
  async function read(start,scroll=false){
    if(!attached()||document.hidden)return;
    if(!libOnline())return suspend();
    const ticket=++revision;
    const fresh=()=>current()&&revision===ticket;
    const raw=q.value;
    offset=start;
    if(raw.length>100||!raw.isWellFormed()||!executionSafe(raw)){
      q.value='';
      dirty=true;
      return notice('请填写最多 100 个字符的关键词，不要输入令牌或控制字符。',true);
    }
    const query={q:raw.trim(),mode:mode.value,kind:pick?'knowledge':kind.value,mine:mine.checked,offset};
    if(query.mode==='content'&&!query.q){
      dirty=true;
      q.focus();
      return notice('检索知识正文需要一个关键词。',true);
    }
    dirty=resume=false;
    notice(query.mode==='content'?'正在检索知识正文…':'正在读取资料…');
    try{
      const data=await request('files/search',query);
      if(!fresh())return;
      if(!libValid(data,query,identity))throw Error();
      const end=Math.max(0,Math.ceil(data.total/data.limit)-1)*data.limit;
      if(start>end)return read(end,scroll);
      snapshot=data;
      if(usage)usage.innerHTML=libUsage(data.usage);
      results.innerHTML=libRecords(data,query.q,prefix);
      if(pick)pickSession?.sync();
      if(scroll)get('Caption').scrollIntoView({block:'start'});
    }catch(error){
      if(fresh())notice(error.status===409?'检索期间资料发生变化，请重新查询。':'无法读取有效资料，请检查连接与权限。',true);
    }
  }
  async function act(verb,id){
    const file=find(id),ticket=revision;
    if(!file||!current())return;
    if(verb==='cite'&&file.kind==='knowledge')return compose(id);
    if(verb==='deleteFile'&&(isAdmin()||file.owner===identity.owner)){
      if(!confirm('确定永久删除「'+file.name+'」？\n'+file.department+' · '+file.owner+'\n资料 ID '+id))return;
      return change(endpoint('files',id,'delete'),{},'资料已删除');
    }
    if(verb!=='download'||downloads.has(id))return;
    downloads.add(id);
    const control=[...results.querySelectorAll('[data-action="download"]')].find(b=>b.dataset.id===id);
    if(control){control.disabled=true;control.textContent='下载中…';}
    try{
      const result=await request('files/'+encodeURIComponent(id));
      if(!current()||revision!==ticket)return;
      if(['id','name','department','owner','createdAt','kind','size'].some(k=>result[k]!==file[k])||typeof result.data!=='string')throw Error();
      const bytes=Uint8Array.from(atob(result.data),c=>c.charCodeAt(0));
      if(bytes.length!==file.size)throw Error();
      const link=document.createElement('a');
      link.download=file.name.replace(/[\\/\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,'_');
      link.href=URL.createObjectURL(new Blob([bytes],{type:'application/octet-stream'}));
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(()=>URL.revokeObjectURL(link.href),30000);
    }catch{
      if(current()&&ticket===revision)toast('下载失败，请重新核对资料和访问权限。');
    }finally{
      downloads.delete(id);
      if(control?.isConnected){control.disabled=false;control.textContent='下载';}
    }
  }
  q.oninput=edit;
  mode.onchange=mine.onchange=edit;
  if(kind)kind.onchange=edit;
  form.onsubmit=e=>{e.preventDefault();void read(0);};
  get('Clear').onclick=()=>{clear();void read(0);};
  if(pick)get('Refresh').onclick=()=>read(dirty?0:offset);
  results.onclick=e=>{
    const b=e.target.closest('button');
    if(!b||!current())return;
    if(b.id===prefix+'Retry')return void read(dirty?0:offset);
    if(b.id==='libRefresh')return void read(offset);
    if(!snapshot)return;
    if(b.id===prefix+'Prev')return void read(offset-snapshot.limit,true);
    if(b.id===prefix+'Next')return void read(offset+snapshot.limit,true);
    const row=find(b.closest('.libRow')?.dataset.id);
    if(row&&b.classList.contains('libPreview'))openReference(row,()=>current()&&find(row.id)===row);
    if(row&&b.classList.contains('libPassage')&&['excerpt','outside'].includes(row.match)){
      const picker=pick?pickSession:null;
      openPassage(root,libMetadata(row),q.value.trim(),()=>current()&&find(row.id)===row,picker);
    }
    if(row&&pick&&b.classList.contains('libToggle'))pickSession?.toggle(row);
  };
  if(libOnline())void read(0);
  else suspend();
  return {current,attached,find,clear,act,refresh,suspend,dispose};
}

function renderLibrary(){
  if(!pool||!canOpen('files'))return resetLibrary();
  if(librarySession?.attached())return;
  resetLibrary();
  const host=$('#content'),root=document.createElement('section');
  root.id='libPage';
  root.innerHTML=`<div class="libPanel panel">
    <div class="libIntro"><div><h2>${icon('file')}${libScope()}</h2>
      <p>可下载共享文件。知识资料还可检索正文、预览引用片段并用于派单。</p></div>
    </div>
    <div id="libUsage"></div>
    ${libQuery('lib')}
  </div><div id="libResults"></div>`;
  views.delete(host);
  host.replaceChildren(root);
  librarySession=librarySearch(root);
}

function closeReference(){
  closePassage();
  const dialog=referenceSession;
  referenceSession=null;
  if(!dialog)return;
  dialog.close();
  dialog.replaceChildren();
  dialog.remove();
}
function libReferenceValid(data,file,identity){
  return libVisible(data,identity)&&data.id===file.id&&data.name===file.name&&data.department===file.department&&
    (file.owner===undefined||file.owner===data.owner)&&(file.createdAt===undefined||file.createdAt===data.createdAt)&&
    typeof data.truncated==='boolean'&&typeof data.text==='string'&&data.text.length===data.units&&
    data.units>0&&data.units<=16000&&data.text.isWellFormed();
}
function openReference(file,active){
  if(!active()||!libOnline()||!libId(file.id))return;
  closeReference();
  const identity=libIdentity();
  const dialog=referenceSession=document.createElement('dialog');
  dialog.id='libReference';
  dialog.setAttribute('aria-labelledby','libRefTitle');
  dialog.innerHTML=`<div class="dialogHead"><h2 id="libRefTitle">引用预览</h2>
      <button type="button" id="libRefClose" aria-label="关闭预览" autofocus>${icon('x')}</button></div>
    <div id="libRefBody"></div>`;
  const body=dialog.querySelector('#libRefBody');
  const live=()=>dialog===referenceSession&&dialog.open&&libAllowed(identity)&&libOnline()&&active();
  async function read(){
    if(!live())return;
    body.innerHTML='<p role="status">正在核对引用内容…</p>';
    try{
      const path='files/'+encodeURIComponent(file.id),exact=libHasRange(file);
      const data=exact?await request(path+'/passage',{start:file.start,end:file.end}):await request(path+'/reference');
      if(!live())return;
      if(!libReferenceValid(data,file,identity)||(exact?
        !passageValid(data)||data.start!==file.start||data.end!==file.end||data.match!==null:
        data.start!==undefined||data.end!==undefined))throw Error();
      body.innerHTML=`<div class="libRefMeta"><strong>${esc(data.name)}</strong>
        <small>${esc(data.department||'未分配部门')} · ${esc(data.owner)} · ${esc(date(data.createdAt))}</small>
        <small>资料 ID&nbsp; ${esc(data.id)}</small></div>
        <p class="libRefNote">以下内容将附在任务指令后，占用 ${libNumber(data.units)} 个字符，包含来源和分隔符。</p>
        ${exact?libRange(file):data.truncated?`<p class="libCaution">仅引用开头的节选。${file.match==='outside'?'命中在引用范围外，关键词所在段落不会随任务发送。':''}</p>`:''}
        <pre id="libText" tabindex="0" aria-label="将发送的引用文字"></pre>`;
      body.querySelector('pre').textContent=data.text;
    }catch(error){
      if(!live())return;
      const message=[403,404].includes(error.status)?'资料已失效或无权访问，请重新选择。':'无法核对引用内容，请检查连接后重试。';
      body.innerHTML=`<div class="libNotice" role="alert" id="libRefError"><span>${message}</span>
        <button type="button" id="libRefRetry">重新读取</button></div>`;
      body.querySelector('button').onclick=read;
    }
  }
  dialog.onclose=()=>{if(referenceSession===dialog)closeReference();};
  dialog.querySelector('#libRefClose').onclick=closeReference;
  document.body.append(dialog);
  dialog.showModal();
  void read();
}

function closePicker(){
  const session=pickSession;
  pickSession=null;
  session?.dispose();
}
function openPicker(){
  const original=knowledgeSession;
  if(!original?.active()||pickSession||submitting)return;
  const dialog=document.createElement('dialog');
  dialog.id='pickDialog';
  dialog.setAttribute('aria-labelledby','pickTitle');
  dialog.innerHTML=`<div class="dialogHead"><h2 id="pickTitle">从全库选择资料</h2>
      <button type="button" id="pickClose" aria-label="关闭选材">${icon('x')}</button>
    </div>
    <div id="pickBody">
      <div class="libCaption"><small>${libScope()} · 仅知识资料</small>
        <button type="button" id="pickRefresh" class="simple">${icon('refresh')}刷新</button></div>
      ${libQuery('pick')}
      <div id="pickSelected"></div>
      <div id="pickResults"></div>
    </div>
    <div id="pickFooter">
      <button type="button" id="pickCount" class="simple" aria-controls="pickSelected"></button>
      <button type="button" id="pickCancel">取消</button>
      <button type="button" class="primary" id="pickApply">应用选择</button>
    </div>`;
  document.body.append(dialog);
  dialog.showModal();
  const selected=original.chosen();
  const initial=JSON.stringify(selected.map(libReference));
  const get=id=>dialog.querySelector('#pick'+id);
  const list=get('Selected'),apply=get('Apply');
  const session=pickSession={dispose,sync,toggle,selection,usePassage};
  const search=librarySearch(dialog,true);
  const live=()=>pickSession===session&&search.current()&&original.active();
  function dispose(){
    closeReference();
    dialog.close();
    search.dispose();
    selected.length=0;
  }
  function sync(){
    for(const button of dialog.querySelectorAll('.libToggle')){
      const picked=selected.some(f=>f.id===button.closest('.libRow').dataset.id);
      button.setAttribute('aria-pressed',String(picked));
      button.disabled=!picked&&selected.length>=3;
      button.innerHTML=icon(picked?'check':'add')+(picked?'已选择':'选择');
    }
  }
  function render(){
    get('Count').textContent='已选 '+selected.length+' / 3';
    apply.disabled=selected.length>3;
    list.innerHTML=`<p role="status">${selected.length>3?'请移除多余资料，最多引用 3 份。':selected.length?
      '按以下顺序随任务发送，应用后生效。':'最多选择 3 份。可跨页选择，调整顺序后再应用。'}</p>`+
      selected.map((f,i)=>`<div class="pickItem" data-id="${esc(f.id)}"${libRangeData(f)}>
        <b>${i+1}</b><div><strong>${esc(f.name)}</strong>
          <small>${esc(f.department||'未分配部门')} · ${esc(f.id.slice(0,8))}</small>${libCaution(f)}</div>
        <div class="pickActions">
          ${libPreviewButton}
          ${libDefaultButton(f)}
          <button type="button" class="pickUp" aria-label="上移" ${i===0?'disabled':''}>${icon('next')}</button>
          <button type="button" class="pickDown" aria-label="下移" ${i===selected.length-1?'disabled':''}>${icon('next')}</button>
          <button type="button" class="pickRemove" aria-label="移除">${icon('x')}</button>
        </div>
      </div>`).join('');
    sync();
  }
  function toggle(file){
    if(!live())return;
    const index=selected.findIndex(f=>f.id===file.id);
    if(index>=0)selected.splice(index,1);
    else if(selected.length<3)selected.push(libMetadata(file));
    render();
  }
  function selection(id){
    if(selected.some(f=>f.id===id))return 'replace';
    return selected.length<3?'add':'full';
  }
  function usePassage(file){
    if(!live()||!libHasRange(file)||selection(file.id)==='full')return;
    const i=selected.findIndex(f=>f.id===file.id);
    const target=i<0?selected.length:i;
    selected[target]=libMetadata(file);
    render();
    const item=list.querySelectorAll('.pickItem')[target];
    item.querySelector('.libPreview').focus({preventScroll:true});
    item.scrollIntoView({block:'nearest'});
  }
  list.onclick=e=>{
    const button=e.target.closest('button');
    if(!button||button.disabled||!live())return;
    const id=button.closest('.pickItem').dataset.id;
    const i=selected.findIndex(f=>f.id===id);
    if(i<0)return;
    if(button.classList.contains('libPreview'))return openReference(selected[i],live);
    if(button.classList.contains('libDefault')){
      selected[i]=libDefault(selected[i]);
      render();
      list.querySelectorAll('.pickItem')[i].querySelector('.libPreview').focus({preventScroll:true});
      return;
    }
    const remove=button.classList.contains('pickRemove');
    const target=remove?Math.min(i,selected.length-2):i+(button.classList.contains('pickUp')?-1:1);
    const [item]=selected.splice(i,1);
    if(!remove)selected.splice(target,0,item);
    render();
    const moved=list.querySelectorAll('.pickItem')[target];
    (moved?.querySelector('.'+button.className+':enabled')||moved?.querySelector('.libPreview')||get('Q')).focus({preventScroll:true});
  };
  get('Count').onclick=()=>list.scrollIntoView({block:'start'});
  get('Close').onclick=get('Cancel').onclick=closePicker;
  dialog.onclose=()=>{if(pickSession===session)closePicker();};
  apply.onclick=()=>{
    if(!live()||selected.length>3)return;
    const changed=initial!==JSON.stringify(selected.map(libReference));
    const docs=selected.slice();
    closePicker();
    if(!changed)return;
    displayKnowledge('',docs);
    form.dispatchEvent(new Event('input',{bubbles:true}));
    $('#libPick').focus({preventScroll:true});
  };
  render();
}

function clearKnowledge(){
  closePicker();
  if(knowledgeSession)closeReference();
  knowledgeSession=null;
  const picker=$('#knowledgePicker');
  picker.onclick=picker.onchange=null;
  picker.replaceChildren();
  picker.hidden=true;
}
function displayKnowledge(knowledge='',references=[]){
  clearKnowledge();
  const recent=pool.files.filter(f=>f.kind==='knowledge').slice(0,12);
  const docs=new Map();
  for(const ref of references)docs.set(ref.id,libMetadata(ref));
  const id=typeof knowledge==='string'?knowledge:knowledge.id;
  const fromLibrary=id&&librarySession?.find(id);
  if(fromLibrary?.kind==='knowledge')docs.set(id,libMetadata(typeof knowledge==='string'?fromLibrary:knowledge));
  const checked=new Set(docs.keys());
  if(id)checked.add(id);
  // Map updates do not change insertion order. This keeps applied references
  // ahead of recent documents in the order used by FormData and the budget.
  for(const f of recent)if(!docs.has(f.id))docs.set(f.id,libMetadata(f));
  const picker=$('#knowledgePicker');
  picker.hidden=false;
  picker.innerHTML=`<div class="libSelectTop"><strong id="libChosen"></strong>
      <button type="button" id="libPick">${icon('searchIcon')}从全库选材</button></div>
    ${docs.size?`<details ${checked.size?'open':''}>
      <summary>已选和最近 12 份知识资料</summary>
      <p>最多引用 3 份。长文默认发送开头节选，可从全库检索正文并指定片段。请核对智能体的访问范围。</p>
      <div class="picks">${[...docs.values()].map(f=>`<div class="libRecent" data-id="${esc(f.id)}"${libRangeData(f)}>
        <label class="tick"><input type="checkbox" name="knowledge" value="${esc(f.id)}" ${checked.has(f.id)?'checked':''}>
          <span>${esc(f.name)}<small>${esc(f.department||'未分配部门')} · ${esc(f.id.slice(0,8))}</small>${libCaution(f)}</span>
        </label><div class="libRecentActions">${libPreviewButton}${libDefaultButton(f)}</div></div>`).join('')}</div>
    </details>`:''}`;
  const identity=libIdentity();
  const session=knowledgeSession={active,chosen};
  function active(){
    return knowledgeSession===session&&libAllowed(identity)&&libOnline()&&$('#composer').open;
  }
  function chosen(){
    return [...picker.querySelectorAll('[name=knowledge]:checked')].map(input=>docs.get(input.value));
  }
  function count(){
    $('#libChosen').textContent='引用资料 · '+chosen().length+' / 3';
  }
  picker.onchange=count;
  picker.onclick=e=>{
    const button=e.target.closest('button');
    if(!button||!active())return;
    if(button.id==='libPick')return openPicker();
    const row=button.closest('.libRecent');
    if(!row)return;
    const file=docs.get(row.dataset.id);
    if(button.classList.contains('libPreview'))return openReference(file,active);
    if(button.classList.contains('libDefault')){
      docs.set(file.id,libDefault(file));
      delete row.dataset.start;
      delete row.dataset.end;
      row.querySelector('.libRange').outerHTML=libCaution(docs.get(file.id));
      button.remove();
      row.querySelector('.libPreview').focus({preventScroll:true});
      if(row.querySelector('input').checked){
        form.dispatchEvent(new Event('input',{bubbles:true}));
        syncKnowledgeBudget();
      }
    }
  };
  count();
  syncKnowledgeBudget();
}
function resetLibrary(){
  closeReference();
  clearKnowledge();
  librarySession?.dispose();
  librarySession=null;
}
function suspendLibrary(){
  closeReference();
  closePicker();
  librarySession?.suspend();
}
function initializeLibrary(){
  document.addEventListener('visibilitychange',()=>{if(document.hidden)suspendLibrary();});
  window.addEventListener('pagehide',suspendLibrary);
  window.addEventListener('storage',event=>{if(!event.key||event.key===tokenKey)resetLibrary();});
}
