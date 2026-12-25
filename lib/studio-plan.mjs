import {createHash} from 'node:crypto';
import {check,validId} from './pool.mjs';

export const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
export const text=(s,n)=>typeof s==='string'&&s.length<=n&&s.isWellFormed()&&!s.includes('\0');
export const title=s=>text(s,72)&&s.trim()&&!/[\p{Cc}\p{Cf}]/u.test(s);
export const types=['agent','model','knowledge','transform','condition','loop','parallel','join','file','approval','http','browser','timer','notify','subflow'];
const fields=['id','type','name','x','y','from','template','target','guard','mode','value','space','folder','filename'];
const variable=/\{\{([^{}]*)\}\}/g;
const numeric=new Map([
  ['above',(a,b)=>a>b],['below',(a,b)=>a<b],['atLeast',(a,b)=>a>=b],['atMost',(a,b)=>a<=b]
]);
const textual=new Map([
  ['contains',(a,b)=>a.includes(b)],['notContains',(a,b)=>!a.includes(b)],
  ['equals',(a,b)=>a===b],['startsWith',(a,b)=>a.startsWith(b)],['endsWith',(a,b)=>a.endsWith(b)]
]);
function pathParts(path){
  const parts=path?.split('.');
  check(parts?.every(key=>key.trim()&&!/[\[\]\p{Cc}]/u.test(key)),
    '请填写以点分隔的 JSON 字段路径，例如 items.0.name');
  return parts;
}
const coord=x=>Number.isInteger(x)&&x>=0&&x<=4000;
// Bend points belong to an immutable drawing, never to dispatch or branch rules.
const pointCoord=x=>Number.isInteger(x)&&x>=0&&x<=5000;
function edgePoints(points){
  if(!Array.isArray(points)||points.length>8)return false;
  for(const p of points)if(!p||typeof p!=='object'||Array.isArray(p)||
    !Object.hasOwn(p,'x')||!Object.hasOwn(p,'y')||Object.keys(p).length!==2||
    !pointCoord(p.x)||!pointCoord(p.y))return false;
  return true;
}
export function plan(nodes){
  check(Array.isArray(nodes)&&nodes.length>=1&&nodes.length<=32,'每个版本需要 1 至 32 个节点');
  const all=new Map(nodes.map(n=>[n?.id,n])),ordered=[],done=new Set();
  check(all.size===nodes.length,'节点编号不能重复');
  for(const n of nodes){
    check(n&&Object.keys(n).every(k=>fields.includes(k)||k==='replacement'&&n.type==='transform')&&/^n[1-9]\d{0,4}$/.test(n.id)&&validId(n.id)&&
      title(n.name)&&types.includes(n.type)&&coord(n.x)&&coord(n.y),'请核对节点名称、类型和画布位置');
    check(Array.isArray(n.from)&&n.from.length<=16&&new Set(n.from.map(e=>e?.id)).size===n.from.length,'请核对连线');
    for(const e of n.from){
      const src=all.get(e?.id);
      check(src&&e.id!==n.id&&Object.keys(e).every(k=>k==='id'||k==='when'||k==='points')&&
        (src.type==='condition'?['yes','no'].includes(e.when):!e.when),'请检查「'+n.name+'」的来源和分支');
      check(e.points===undefined||edgePoints(e.points),
        '请检查「'+n.name+'」的连线拐点，每条线最多 8 个，坐标须为 0 到 5000 的整数');
    }
    for(const k of ['target','guard','mode','value','replacement','space','folder','filename','template'])
      check(n[k]===undefined||text(n[k],k==='template'?4000:512),'节点参数过长或无效');
    const t=n.template||'';
    check(!/[{}]{2}/.test(t.replace(variable,(_,raw)=>{
      const key=raw.trim();
      check(['input','data'].includes(key)||n.from.some(e=>e.id===key),'「'+n.name+'」只能引用流程输入和直接相连的上游变量');
      return '';
    })),'请检查变量括号');
    if(n.type==='condition')check(n.mode==='missing'||n.value?.trim()&&
      (textual.has(n.mode)||numeric.has(n.mode)&&Number.isFinite(Number(n.value))),'请核对分支条件');
    if(n.type==='transform'){
      check(['template','trim','replace','json'].includes(n.mode),'请选择文本处理方式');
      if(n.mode==='replace')check(n.value?.length,'请填写要查找的文字');
      if(n.mode==='json')pathParts(n.value);
    }
    if(n.type==='timer')check(['at','delay'].includes(n.mode)&&/^\d{1,13}$/.test(n.value||'')&&
      Number(n.value)>0&&(n.mode==='at'||Number(n.value)<=2592000),'请指定执行时间或 1 至 2592000 秒延迟');
    if(n.type==='file'){
      check(['save','copy','read'].includes(n.mode),'请选择文件操作');
      if(n.mode!=='read')check(n.space&&n.filename?.trim()&&!/[\\\/:\p{C}]/u.test(n.filename)&&n.filename.length<=120,'请选择目标空间并填写文件名');
    }
    if(n.type==='join')check(n.from.length>=2,'汇合至少需要两个上游节点');
    if(n.type==='parallel')check(nodes.filter(m=>m.from?.some?.(e=>e?.id===n.id)).length>=2,'并行节点需要连接至少两个下游节点');
  }
  while(ordered.length<nodes.length){
    const wave=nodes.filter(n=>!done.has(n.id)&&n.from.every(e=>done.has(e.id)));
    check(wave.length,'存在循环连线，请改用有界循环节点');
    wave.forEach(n=>{ordered.push(n);done.add(n.id);});
  }
  return ordered;
}

// A join can accept an inactive branch, but no other node should run on missing data.
export function variables(n,states,input,single=false){
  const refs=n.from.map(e=>({e,s:states[e.id]}));
  if(!single&&refs.some(({s})=>!['done','skipped'].includes(s.status)))return null;
  const active=single?[]:refs.filter(({s,e})=>s.status==='done'&&(!e.when||e.when===s.branch));
  if(!single&&refs.length&&(n.type==='join'?!active.length:active.length!==refs.length))return {skip:true};
  const data=active.length?active.map(({s})=>s.output).join('\n\n'):input;
  // Limit substitutions before assembling repeated upstream results.
  let expanded=0;
  const value=n.template?n.template.replace(variable,(_,raw)=>{
    const k=raw.trim();
    const part=k==='input'?input:k==='data'?data:single?input:active.find(({e})=>e.id===k)?.s.output??'';
    expanded+=part.length;
    check(expanded<=16000,'节点输入超过 16000 字，请缩短上游结果');
    return part;
  }):data;
  check(text(value,16000),'节点输入超过 16000 字或编码无效，请缩短上游结果');
  return {value};
}
export function choose(n,data){
  if(n.mode==='missing')return data.trim()?'no':'yes';
  if(numeric.has(n.mode)){
    check(data.trim()&&Number.isFinite(Number(data)),'比较数值时需要纯数字输入');
    return numeric.get(n.mode)(Number(data),Number(n.value))?'yes':'no';
  }
  check(textual.has(n.mode),'请核对分支条件');
  return textual.get(n.mode)(data,n.value)?'yes':'no';
}

// The template has already been expanded once. Treat the output as data.
export function transform(n,data){
  if(n.mode==='template')return data;
  if(n.mode==='trim')return data.trim();
  if(n.mode==='replace'){
    const replacement=n.replacement??'';
    check(n.value?.length,'请填写要查找的文字');
    const parts=data.split(n.value);
    check(data.length+(parts.length-1)*(replacement.length-n.value.length)<=16000,'替换结果超过 16000 字');
    return parts.join(replacement);
  }
  check(n.mode==='json','请选择文本处理方式');
  let value;
  try{
    // Preserve large numeric IDs exactly, even inside selected arrays or objects.
    value=JSON.parse(data,(_,v,context)=>typeof v==='number'?JSON.rawJSON(context.source):v);
  }catch{check(false,'请检查输入的 JSON 格式和嵌套层数');}
  for(const key of pathParts(n.value)){
    check(value!==null&&typeof value==='object'&&!JSON.isRawJSON(value)&&Object.hasOwn(value,key)&&
      (!Array.isArray(value)||/^(0|[1-9]\d*)$/.test(key)),'未找到 JSON 字段，请核对路径和数组下标');
    value=value[key];
  }
  const output=typeof value==='string'?value:JSON.stringify(value);
  check(text(output,16000),'JSON 提取结果超过 16000 字或编码无效');
  return output;
}

// Only an operator of the controller host can define a destination. The editor
// never receives URLs, headers or a way to construct an address from variables.
export function endpoints(raw){
  if(!raw)return new Map();
  let rows;
  try{rows=JSON.parse(raw);}catch{}
  check(Array.isArray(rows)&&rows.length<=32,'CLAWPOOL_STUDIO_ENDPOINTS 必须是接口配置数组');
  const result=new Map();
  for(const r of rows){
    let u;
    try{u=new URL(r.url);}catch{}
    check(validId(r?.id)&&!result.has(r.id)&&title(r.name)&&u&&!u.username&&!u.password&&!u.hash&&!u.search&&
      (u.protocol==='https:'||u.protocol==='http:'&&['127.0.0.1','[::1]'].includes(u.hostname))&&
      (r.token===undefined||text(r.token,4096)&&/^[!-~]+$/.test(r.token)&&r.token.length>=8&&u.protocol==='https:'),'请检查工作流接口名称、HTTPS 地址或专用令牌');
    result.set(r.id,{...r,url:u.href,guard:digest([r.id,u.href])});
  }
  return result;
}
export async function postEndpoint(r,input,id){
  const res=await fetch(r.url,{method:'POST',signal:AbortSignal.timeout(20000),redirect:'error',
    headers:{'Content-Type':'application/json','Idempotency-Key':id,...(r.token?{authorization:'Bearer '+r.token}:{})},
    body:JSON.stringify({input,requestId:id})});
  if(!res.ok){await res.body?.cancel();check(false,'接口返回 HTTP '+res.status);}
  const buf=[];let length=0;
  for await(const b of res.body??[]){length+=b.length;check(length<=65536,'接口响应过大');buf.push(b);}
  const value=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(buf));
  check(!r.token||!value.includes(r.token),'接口回显了凭据，已丢弃回执');
  return {value};
}
