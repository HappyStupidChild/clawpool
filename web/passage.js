'use strict';

// A passage is a range in an immutable source. Keep only that range when the
// reader closes. The query, text and highlight never enter the task form.
let passageSession=null;

function passageValid(data){
  if(!libHasRange(data)||!libCount(data.length)||data.length>512*1024||data.end>data.length||
    data.truncated!==(data.start!==0||data.end!==data.length))return false;
  const header=data.text.slice(0,data.units-(data.end-data.start));
  return header.endsWith(data.name+'\n[指定片段 '+(data.start+1)+'–'+data.end+' / '+data.length+']\n');
}
function passageMatches(data,q,index,span){
  const m=data.match;
  return passageValid(data)&&m?.index===index&&libCount(m.total)&&m.total>=index&&m.total<=data.length&&
    libCount(m.offset)&&m.offset>=data.units-(data.end-data.start)&&m.length===q.length&&
    libLower(data.text.slice(m.offset,m.offset+m.length))===libLower(q)&&
    (span==='line'?!/[\r\n]/.test(data.text.slice(-(data.end-data.start))):data.end-data.start<=span);
}
function closePassage(){
  const session=passageSession;
  passageSession=null;
  session?.dispose();
}

function openPassage(root,file,q,active,picker){
  if(!active()||!libOnline()||!libId(file.id)||!q)return;
  closeReference();
  const identity=libIdentity();
  const dialog=document.createElement('dialog');
  const action=picker?.selection(file.id);
  const label=action==='replace'?'替换暂选片段':picker?'加入暂选':'用于新任务';
  dialog.id='passageDialog';
  dialog.setAttribute('aria-labelledby','psTitle');
  dialog.innerHTML=`<div class="dialogHead">
      <h2 id="psTitle">选取引用片段</h2>
      <button type="button" id="psClose" aria-label="关闭片段" autofocus>${icon('x')}</button>
    </div>
    <div id="psBody">
      <div class="psSource"><span class="psDoc">${icon('jobs')}</span>
        <div><strong>${esc(file.name)}</strong>
          <small>${esc(file.department||'未分配部门')} · ${esc(file.owner)} · ID ${esc(file.id.slice(0,8))}</small>
        </div>
      </div>
      <div class="psTools">
        <form id="psJumpForm" autocomplete="off" novalidate>
          <button type="button" id="psPrev" aria-label="上一处" title="上一处" disabled>${icon('next')}<span>上一处</span></button>
          <input type="number" inputmode="numeric" aria-label="命中序号" id="psIndex" min="1" step="1" value="1" required>
          <span id="psTotal"></span>
          <button type="submit" id="psJump" class="simple">跳转</button>
          <button type="button" id="psNext" aria-label="下一处" title="下一处" disabled><span>下一处</span>${icon('next')}</button>
        </form>
        <label for="psSpan">引用范围
          <select id="psSpan">
            <option value="line">仅本行</option>
            <option value="400">约 400 字符</option>
            <option value="1200" selected>约 1,200 字符</option>
            <option value="3600">约 3,600 字符</option>
          </select>
        </label>
      </div>
      <div class="psMeta"><strong>实际发送内容</strong><small id="psRange" role="status" title="按 UTF-16 代码单元计算"></small></div>
      <div id="psNotice" hidden>
        <span role="alert" id="psError"></span>
        <button type="button" id="psRetry">重新读取</button>
      </div>
      <pre id="psText" tabindex="0" aria-label="实际发送的引用文字"></pre>
      <p id="psTip"></p>
    </div>
    <div id="psFooter">
      <small id="psUnits"></small>
      <button type="button" id="psCancel">取消</button>
      <button type="button" class="primary" id="psApply" disabled>${label}</button>
    </div>`;
  const get=id=>dialog.querySelector('#ps'+id);
  const body=get('Body'),input=get('Index'),select=get('Span'),apply=get('Apply'),text=get('Text');
  const session=passageSession={root,dispose};
  const live=()=>passageSession===session&&dialog.open&&libAllowed(identity)&&libOnline()&&active();
  const observer=new ResizeObserver(reveal);
  observer.observe(text);
  let revision=0,index=1,total=0,chosen=null;
  function dispose(){
    q='';
    revision++;
    chosen=null;
    observer.disconnect();
    text.replaceChildren();
    dialog.close();
    dialog.replaceChildren();
    dialog.remove();
  }
  function sync(){
    get('Jump').disabled=input.disabled=!total;
    get('Prev').disabled=index<=1;
    get('Next').disabled=index>=total;
    get('Total').textContent='/ '+(total?libNumber(total):'—')+' 处';
    apply.disabled=!chosen||input.valueAsNumber!==index||action==='full';
  }
  function error(message,retry){
    get('Notice').hidden=false;
    get('Error').textContent=message;
    get('Retry').hidden=!retry;
  }
  // Reposition after a rotation or a change of line wrapping. A long title
  // can move the entire preview below the fold on a small phone.
  function reveal(){
    const mark=text.querySelector('mark');
    if(!mark||!live())return;
    text.scrollTop=mark.offsetTop-(text.clientHeight-mark.offsetHeight)/2;
    const area=body.getBoundingClientRect(),highlight=mark.getBoundingClientRect();
    if(highlight.bottom>area.bottom-8)body.scrollTop+=highlight.bottom-area.bottom+10;
    else if(highlight.top<area.top+8)body.scrollTop+=highlight.top-area.top-10;
  }
  function preview(data){
    const {offset,length}=data.match;
    const mark=document.createElement('mark');
    mark.textContent=data.text.slice(offset,offset+length);
    // Preserve the two leading separators in the exact text and selection.
    const gap=document.createElement('span');
    gap.textContent=data.text.startsWith('\n\n')?'\n\n':'';
    text.replaceChildren(gap,data.text.slice(gap.textContent.length,offset),mark,data.text.slice(offset+length));
    text.hidden=false;
    get('Range').textContent='第 '+(data.start+1)+'–'+data.end+' 位 / 全文 '+data.length+' 位';
    get('Units').textContent='占用 '+libNumber(data.units)+' 字符';
    const note=action==='full'?'已选满 3 份，请先移除一份再添加。':
      action==='replace'?'同一份资料只能选一个片段，替换后保留原顺序。':
      picker?'点击「应用选择」后才会更新任务。':'填入新任务后，请核对再提交。';
    get('Tip').textContent=(select.value==='line'?'单行最多 4,000 字符。':'')+note;
    get('Tip').classList.toggle('psFull',action==='full');
    reveal();
  }
  async function read(next){
    if(!live())return;
    if(!Number.isSafeInteger(next)||next<1||total&&next>total){
      error('请输入 1 至 '+libNumber(total)+' 之间的命中序号。',false);
      input.focus();
      return;
    }
    const ticket=++revision;
    const fresh=()=>live()&&ticket===revision;
    const span=select.value==='line'?'line':Number(select.value);
    index=next;
    input.value=String(index);
    if(chosen)body.style.minHeight='min('+body.clientHeight+'px, max(0px, 94dvh - 144px))';
    chosen=null;
    sync();
    text.replaceChildren();
    text.hidden=true;
    get('Notice').hidden=true;
    get('Tip').textContent=get('Units').textContent='';
    get('Range').textContent='正在核对片段…';
    try{
      const data=await request('files/'+encodeURIComponent(file.id)+'/passage',{q,index,span});
      if(!fresh())return;
      body.style.minHeight='';
      if(!libReferenceValid(data,file,identity)||!passageMatches(data,q,index,span)||
        total&&total!==data.match.total)throw Error();
      total=data.match.total;
      input.max=String(total);
      preview(data);
      chosen={start:data.start,end:data.end};
      sync();
    }catch(e){
      if(!fresh())return;
      body.style.minHeight='';
      get('Range').textContent='';
      error([403,404].includes(e.status)?'资料已失效或无权访问，请重新选择。':
        e.status===422?'未找到这处匹配，请核对序号或重新检索。':'无法核对选取的片段，请重试。',true);
    }
  }
  get('JumpForm').onsubmit=e=>{e.preventDefault();void read(input.valueAsNumber);};
  input.oninput=()=>{
    if(get('Retry').hidden)get('Notice').hidden=true;
    sync();
  };
  select.onchange=()=>read(index);
  get('Retry').onclick=()=>read(index);
  get('Prev').onclick=()=>read(index-1);
  get('Next').onclick=()=>read(index+1);
  get('Close').onclick=get('Cancel').onclick=closePassage;
  apply.onclick=()=>{
    if(!live()||!chosen||apply.disabled)return;
    const entry={...file,...chosen};
    closePassage();
    if(picker)picker.usePassage(entry);
    else compose(entry);
  };
  dialog.onclose=()=>{if(passageSession===session)closePassage();};
  document.body.append(dialog);
  dialog.showModal();
  void read(1);
}
