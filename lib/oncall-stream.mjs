import {safeText} from './oncall-actions.mjs';

// Show only the assistant's answer, never a partial operation, tool arguments
// or reasoning fields. Final parsing and all authorization still happen upstream.
function visible(raw,secret){
  const trimmed=raw.trimStart().replace(/^\x60\x60\x60(?:json)?\s*/i,'');
  let value=trimmed;
  if(trimmed.startsWith('{')){
    const begin=/^\{\s*"answer"\s*:\s*"/.exec(trimmed);
    if(!begin)return '';
    const part=/^(?:[^"\\]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*/.exec(trimmed.slice(begin[0].length))[0];
    try{value=JSON.parse('"'+part+'"');}catch{return '';}
  }
  if(!safeText(value,1200)||value.startsWith('\x60'))return '';
  if(secret){
    if(value.includes(secret))return '';
    for(let n=Math.min(secret.length-1,value.length);n>0;n--){
      if(value.endsWith(secret.slice(0,n)))return value.slice(0,-n);
    }
  }
  return value;
}

// A tool request or refusal is not a completed assistant reply, even with text.
const unfinished=m=>!!(m?.refusal||m?.tool_calls?.length||m?.function_call);
export function completionIssue(value){
  const choice=value?.choices?.[0],m=choice?.message;
  if(value?.error||unfinished(m)||choice?.error||
    (choice?.finish_reason!==undefined&&choice.finish_reason!=='stop'))
    return '模型回复未完成、被拦截或仍需调用工具，已丢弃本次输出';
  if(typeof m?.content!=='string'||!m.content.trim())return '模型未返回有效文本';
  return '';
}

export async function readStream(body,c,stream,authorize){
  const incomplete=()=>{const message='模型回复不完整，已停止本次分析';throw Object.assign(Error(message),{diagnostic:message});};
  const decoder=new TextDecoder('utf-8',{fatal:true});
  let pending='',answer='',done=false,size=0,usage,stopped=false;
  const receive=line=>{
    if(!line.startsWith('data:'))return;
    const part=line.slice(5).trim();
    if(!part)return;
    if(part==='[DONE]'){done=true;return;}
    const data=JSON.parse(part);
    if(data.error)incomplete();
    if(data.usage)usage=data.usage;
    const choice=data.choices?.[0];
    if(choice?.error||unfinished(choice?.delta)||unfinished(choice?.message))incomplete();
    const delta=choice?.delta?.content;
    if(choice?.finish_reason){
      if(choice.finish_reason!=='stop')incomplete();
      stopped=true;
    }
    if(typeof delta!=='string'||!delta)return;
    answer+=delta;
    if(answer.length>4096||(c.secret&&answer.includes(c.secret)))throw Error('invalid response');
    authorize();
    stream.preview=visible(answer,c.secret);
  };
  for await(const bytes of body){
    stream.controller.signal.throwIfAborted();
    size+=bytes.length;
    if(size>1024*1024)throw Error('oversize stream');
    pending+=decoder.decode(bytes,{stream:true});
    const lines=pending.split('\n');pending=lines.pop();
    for(const line of lines){
      receive(line);
      if(done)break;
    }
    if(done)break;
  }
  if(!done)receive(pending+decoder.decode());
  if(!done&&!stopped)incomplete();
  return {choices:[{message:{content:answer}}],usage};
}
