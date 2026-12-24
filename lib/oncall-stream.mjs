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

export async function readStream(body,c,stream,authorize){
  const decoder=new TextDecoder('utf-8',{fatal:true});
  let pending='',answer='',done=false,size=0,usage,stopped=false;
  const receive=line=>{
    if(!line.startsWith('data:'))return;
    const part=line.slice(5).trim();
    if(!part)return;
    if(part==='[DONE]'){done=true;return;}
    const data=JSON.parse(part);
    if(data.error)throw Error('stream error');
    if(data.usage)usage=data.usage;
    const choice=data.choices?.[0];
    const delta=choice?.delta?.content;
    if(choice?.finish_reason){
      if(choice.finish_reason!=='stop')throw Error('incomplete stream');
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
  if(!done&&!stopped)throw Error('incomplete stream');
  return {choices:[{message:{content:answer}}],usage};
}
