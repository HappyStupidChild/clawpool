'use strict';

const resultWarnings={
  truncated:'结果过长，已截断。只保留了前段文本，请联系执行机负责人核对原文。',
  omitted:'只收到了文本，附件未传输。请联系执行机负责人核对原件。',
  invalid:'文本含无效字符，已替换。请核对原文后再使用。',
  empty:'本次没有返回文字结果。请先核对执行记录，避免重复派单。'
};

function resultHint(job){
  if(job.status!=='succeeded'||!job.outputWarning||!canOpen('results'))return '';
  return '<small class="resultHint">结果需核对</small>';
}

function resultLink(){
  return canOpen('results')?'<a data-results href="#results">'+icon('file')+'结果中心'+icon('next')+'</a>':'';
}

function resultText(j,attr=''){
  const output=typeof j.output==='string'?j.output:'';
  const warning=!output.trim()?'empty':j.outputWarning||'';
  const text=warning?(Object.hasOwn(resultWarnings,warning)?resultWarnings[warning]:'结果可能不完整，请核对原文。'):'';
  const empty=warning==='empty';
  // A span preserves a leading newline after <pre>. Numeric entities prevent
  // HTML line-ending conversion from changing CR or CRLF in the saved text.
  return `<section class="resultText" data-job="${esc(j.id)}" data-warning="${esc(warning)}">
    <div class="resultBar"><h3>执行结果</h3>${empty?'':`<div>
      <button type="button" data-result-copy>${icon('copy')}复制结果</button>
      <button type="button" data-result-download><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5"/></svg>下载 TXT</button>
    </div>`}</div>
    ${text?`<p class="resultWarning">${esc(text)}</p>`:''}
    ${empty?'':`<pre ${attr} tabindex="0" aria-label="执行结果正文"><span>${esc(output).replaceAll('\r','&#13;')}</span></pre>
    <p class="resultFeedback" role="status"></p>`}
  </section>`;
}

document.addEventListener('click',async event=>{
  const action=event.target.closest?.('[data-result-copy],[data-result-download]');
  if(!action)return;
  const panel=action.closest('.resultText'),pre=panel?.querySelector('pre');
  const id=panel?.dataset.job,dialog=panel?.closest('dialog');
  if(!pre||!dialog||!/^[\w-]{1,64}$/.test(id))return;
  const active=()=>pool&&activeToken===sessionStorage.getItem(tokenKey)&&canOpen('results')&&
    !document.hidden&&dialog.open&&panel.isConnected&&$('#warning').hidden;
  if(!active())return;
  const text=pre.textContent,feedback=panel.querySelector('.resultFeedback');
  const partial=!!panel.dataset.warning;
  if(action.hasAttribute('data-result-download')){
    const link=document.createElement('a');
    try{
      link.href=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}));
      link.download='ClawPool-'+id+(partial?'-partial':'')+'.txt';
      document.body.append(link);
      link.click();
      feedback.textContent='已请求下载'+(partial?'（仅现有文本）':'')+'。若浏览器打开预览，可用系统分享菜单存到文件。';
    }catch{
      feedback.textContent='浏览器无法保存文件，请使用「复制结果」。';
    }finally{
      link.remove();
      if(link.href)setTimeout(()=>URL.revokeObjectURL(link.href),60_000);
    }
    return;
  }
  try{
    await navigator.clipboard.writeText(text);
    if(active())feedback.textContent=partial?'已复制现有文本，请核对原文。':'已复制结果。';
  }catch{
    if(!active())return;
    feedback.textContent='无法直接写入剪贴板，请手动复制已选中的文字。';
    pre.focus({preventScroll:true});
    const range=document.createRange(),selection=window.getSelection();
    range.selectNodeContents(pre);
    selection?.removeAllRanges();
    selection?.addRange(range);
  }
});
