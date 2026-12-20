'use strict';

// Only send IDs and optional ranges. Counting the author's instruction
// locally keeps drafts out of network requests until the actual submission.
const knowledgeCounter=(()=>{
  const composer=document.getElementById('composer');
  const editor=document.getElementById('jobForm');
  const prompt=editor.elements.prompt;
  const box=document.createElement('section');
  box.id='knowledgeBudget';
  box.setAttribute('aria-label','任务长度');
  box.hidden=true;
  box.innerHTML=`<div><span data-info></span><span data-count></span></div>
    <progress max="16000" value="0" aria-label="任务总长度"></progress>
    <p role="status"></p><button type="button" class="simple" hidden>重新核对资料</button>`;
  document.getElementById('knowledgePicker').after(box);
  const meter=box.querySelector('progress'),info=box.querySelector('[data-info]');
  const amount=box.querySelector('[data-count]'),note=box.querySelector('p'),retry=box.querySelector('button');
  const number=n=>n.toLocaleString('zh-CN');
  const limit=16000;
  const formError=document.getElementById('formError');
  let current=null,shownError='';
  function reject(message){
    formError.textContent=shownError=message;
    box.scrollIntoView({block:'center'});
    return false;
  }
  function draw(){
    const entry=current;
    if(!entry||!composer.open)return;
    const count=entry.ids.length,units=prompt.value.trim().length+entry.units;
    const over=units>limit;
    const warning=entry.error||(over?'超出 '+number(units-limit)+'，请缩短指令或减少引用资料。':
      entry.clipped?entry.clipped+' 份资料较长，将只引用开头内容。':'');
    if(shownError){
      if(formError.textContent===shownError)formError.textContent=warning&&(over||entry.invalid||count>3)?warning:'';
      shownError=formError.textContent===warning?warning:'';
    }
    const pending=entry.pending||entry.error;
    amount.textContent=(pending?'指令 ':'')+number(units)+' / 16,000';
    amount.dataset.count=String(units);
    info.textContent=entry.pending?'正在核对引用长度…':count?count+' 份资料'+
      (entry.error?'':' · 占用 '+number(entry.units)):'任务总长度';
    meter.value=Math.min(units,limit);
    note.textContent=warning;
    retry.hidden=!entry.retry;
    box.classList.toggle('kbError',!!entry.error||over);
    box.classList.toggle('kbPlain',!count&&units<12000);
    box.hidden=false;
  }

  async function sync(){
    const ids=selectedKnowledge(),token=activeToken,owner=pool?.user.id;
    const entry=current={ids,units:0,clipped:0,pending:false,error:'',retry:false};
    if(ids.length>3)entry.error='最多引用 3 份知识资料。';
    else entry.pending=!!ids.length;
    await Promise.resolve(); // compose() fills the picker before showModal()
    const live=()=>entry===current&&composer.open&&pool?.user.id===owner&&token===activeToken&&
      token===sessionStorage.getItem(tokenKey);
    if(!live())return;
    draw();
    if(!entry.pending)return;
    try{
      const r=await request('jobs/knowledge',{knowledge:ids});
      if(!live())return;
      if(r.limit!==limit||!Array.isArray(r.items)||r.items.length!==ids.length||
        r.items.some((item,i)=>item.id!==(ids[i].id??ids[i])||item.start!==ids[i].start||item.end!==ids[i].end||
          !Number.isSafeInteger(item.units)||item.units<1||
          item.units>limit||typeof item.truncated!=='boolean')||
        r.units!==r.items.reduce((sum,item)=>sum+item.units,0))throw Error();
      entry.units=r.units;
      entry.clipped=r.items.filter(item=>item.truncated&&item.start===undefined).length;
    }catch(error){
      if(!live())return;
      entry.invalid=[400,403,404].includes(error.status);
      entry.error=entry.invalid?'所选资料不可用，请取消引用或重新选择。':'尚未确认资料长度，可重新核对。提交时会再次检查。';
      entry.retry=true;
    }
    entry.pending=false;
    draw();
  }
  function check(){
    const ids=selectedKnowledge();
    if(ids.length>3)return reject('最多引用 3 份知识资料。');
    if(!current||JSON.stringify(current.ids)!==JSON.stringify(ids))return true;
    draw();
    // The controller independently checks the real documents at submission,
    // including when the estimate is still pending or the network was slow.
    if(current.invalid||prompt.value.trim().length+current.units>limit){
      return reject(note.textContent);
    }
    return true;
  }
  prompt.addEventListener('input',draw);
  editor.addEventListener('change',e=>{if(e.target.name==='knowledge')void sync();});
  retry.onclick=()=>void sync();
  composer.addEventListener('close',()=>{
    if(composer.open)return;
    current=null;
    shownError='';
    box.hidden=true;
    info.textContent=amount.textContent=note.textContent='';
    delete amount.dataset.count;
    meter.value=0;
  });
  return {sync,check};
})();

function syncKnowledgeBudget(){void knowledgeCounter.sync();}
function checkKnowledgeBudget(){return knowledgeCounter.check();}
