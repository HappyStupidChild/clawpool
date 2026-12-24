import {spawn} from 'node:child_process';
import {constants,accessSync} from 'node:fs';
import {inflateRawSync} from 'node:zlib';
import {request} from 'node:https';
import {lookup} from 'node:dns/promises';
import {isIPv4} from 'node:net';
import {check} from './pool.mjs';

const cap=524288;
const choose=exe=>['/usr/bin/','/opt/homebrew/bin/','/usr/local/bin/'].map(root=>root+exe).find(path=>{
  try{accessSync(path,constants.X_OK);return true;}catch{return false;}
});
const tess=choose('tesseract'),pdf=choose('pdftotext');
const hosts=()=>String(process.env.CLAWPOOL_KNOWLEDGE_HOSTS||'').toLowerCase().split(',').map(x=>x.trim())
  .filter(x=>/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,63}$/.test(x)).slice(0,64);
export const capabilities=admin=>({ocr:!!tess,pdf:!!pdf,hosts:admin?hosts():[]});
const fail='无法解析文件，请检查格式、大小与加密状态';
const decoder=new TextDecoder('utf-8',{fatal:true});
function decode(b){
  try{return decoder.decode(b);}catch{check(false,'需要 UTF-8 编码的文本');}
}
const entities={amp:'&',quot:'"',apos:"'",lt:'<',gt:'>',nbsp:' '};
const unescape=s=>s.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|amp|quot|apos|lt|gt|nbsp);/gi,(_,v)=>{
  if(v[0]!=='#')return entities[v.toLowerCase()];
  const n=v[1].toLowerCase()==='x'?parseInt(v.slice(2),16):Number(v.slice(1));
  return n&&n<=0x10ffff&&!(n>=0xd800&&n<=0xdfff)?String.fromCodePoint(n):' ';
});
const strip=s=>unescape(s.replace(/<[^>]{0,4096}>/g,''));
export function webText(s){
  // Scan once, including malformed HTML with an unclosed script or comment.
  const out=[];
  let i=0,skip='';
  while(i<s.length){
    const open=s.indexOf('<',i);
    if(!skip)out.push(s.slice(i,open<0?s.length:open));
    if(open<0)break;
    if(s.startsWith('<!--',open)){
      const end=s.indexOf('-->',open+4);
      if(end<0)break;
      i=end+3;
      continue;
    }
    const end=s.indexOf('>',open+1);
    if(end<0)break;
    const tag=/^\s*(\/?[a-z0-9]+)/i.exec(s.slice(open+1,Math.min(end,open+65)))?.[1].toLowerCase();
    if(skip){if(tag==='/'+skip)skip='';}
    else if(['script','style','svg','noscript','nav','footer','template','iframe'].includes(tag))skip=tag;
    else if(['br','/p','/div','/li','/article','/section','/tr','/h1','/h2','/h3','/h4','/h5','/h6'].includes(tag))out.push('\n');
    else if(tag==='/td')out.push('\t');
    i=end+1;
  }
  return unescape(out.join('')).replace(/[ \t]+/g,' ').split('\n').map(s=>s.trim()).filter(Boolean).join('\n');
}

// Only decode named OOXML parts in memory. No extraction, macros or external relationships.
export function officeText(bytes,type){
  const parts=new Map(),end=bytes.lastIndexOf(Buffer.from([80,75,5,6]));
  check(end>=0&&end+22<=bytes.length,fail);
  const count=bytes.readUInt16LE(end+10);
  let pos=bytes.readUInt32LE(end+16),left=8*1024*1024;
  check(count<=4096,fail);
  for(let i=0;i<count;i++){
    check(pos+46<=end&&bytes.readUInt32LE(pos)===0x02014b50,fail);
    const len=bytes.readUInt16LE(pos+28),name=bytes.subarray(pos+46,pos+46+len).toString('utf8');
    const compression=bytes.readUInt16LE(pos+10),n=bytes.readUInt32LE(pos+20),size=bytes.readUInt32LE(pos+24);
    const offset=bytes.readUInt32LE(pos+42),encrypted=bytes.readUInt16LE(pos+8)&1;
    pos+=46+len+bytes.readUInt16LE(pos+30)+bytes.readUInt16LE(pos+32);
    if(!/^(?:word\/document|ppt\/slides\/slide\d+|xl\/sharedStrings|xl\/worksheets\/sheet\d+)\.xml$/.test(name))continue;
    check(!encrypted&&size<=left&&size>0&&[0,8].includes(compression)&&offset+30<=end&&bytes.readUInt32LE(offset)===0x04034b50,fail);
    const start=offset+30+bytes.readUInt16LE(offset+26)+bytes.readUInt16LE(offset+28);
    check(start+n<=end&&!parts.has(name),fail);
    const packed=bytes.subarray(start,start+n);
    let data=packed;
    if(compression===8)try{data=inflateRawSync(packed,{maxOutputLength:size});}catch{check(false,fail);}
    check(data.length===size,fail);
    left-=size;parts.set(name,decode(data));
  }
  if(type==='docx'){
    check(parts.has('word/document.xml'),fail);
    return strip(parts.get('word/document.xml').replace(/<\/w:p>|<w:br\s*\/>/g,'\n').replace(/<w:tab\s*\/>/g,'\t'));
  }
  const sorted=[...parts.keys()].sort((a,b)=>a.localeCompare(b,'en',{numeric:true}));
  if(type==='pptx')return sorted.filter(n=>n.startsWith('ppt/')).map(n=>strip(parts.get(n).replace(/<\/a:p>/g,'\n'))).join('\n\n');
  const shared=Array.from((parts.get('xl/sharedStrings.xml')||'').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g),m=>strip(m[1]));
  const rows=[];
  let length=0;
  for(const n of sorted.filter(n=>n.startsWith('xl/worksheets/'))){
    rows.push(n.slice(14,-4));
    for(const [,row] of parts.get(n).matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)){
      const values=[];
      for(const [,attr,cell] of row.matchAll(/<c\b([^>]*?)(?<!\/)>([\s\S]*?)<\/c>/g)){
        const val=/<v>([^<]*)<\/v>/.exec(cell)?.[1];
        const item=/\bt="s"/.test(attr)?shared[Number(val)]||'':val==null?strip(cell):unescape(val);
        length+=item.length+1;check(length<=cap,'表格正文超过 512 KiB');
        values.push(item);
      }
      rows.push(values.join('\t'));
    }
  }
  return rows.join('\n');
}

async function run(exe,args,data){
  check(exe,'调度端缺少文档解析组件，请查看部署说明',409);
  const child=spawn(exe,args,{timeout:30000,killSignal:'SIGKILL',stdio:['pipe','pipe','ignore'],
    env:{PATH:'/usr/bin:/bin',OMP_THREAD_LIMIT:'1',LC_ALL:'C'}});
  child.stdin.on('error',()=>{});child.stdin.end(data);
  const buffers=[];let size=0;
  child.stdout.on('data',chunk=>{
    size+=chunk.length;
    if(size<=cap)buffers.push(chunk);
    else child.kill('SIGKILL');
  });
  const code=await new Promise(resolve=>{child.once('error',()=>resolve(-1));child.once('close',resolve);});
  check(code===0&&size<=cap,'解析超时、正文过长或组件不可用，请检查 PDF、图片及 OCR 语言包');
  return decode(Buffer.concat(buffers));
}
export async function extract(name,data,lang='chi_sim+eng'){
  check(typeof name==='string'&&Buffer.isBuffer(data)&&data.length&&data.length<=5242880,fail);
  const type=name.toLowerCase().split('.').pop();
  let result;
  if(['md','txt','csv','json','log','html','htm'].includes(type)){
    result=decode(data);
    if(type==='html'||type==='htm')result=webText(result);
  }else if(['docx','xlsx','pptx'].includes(type))result=officeText(data,type);
  else if(type==='pdf'){
    check(data.subarray(0,5).toString()==='%PDF-',fail);
    result=await run(pdf,['-enc','UTF-8','-','-'],data);
  }else if(['jpg','jpeg','png','webp'].includes(type)){
    check(['chi_sim+eng','eng','chi_tra+eng'].includes(lang),'不支持的 OCR 语言');
    check(data.subarray(0,4).toString('hex')==='89504e47'||data.subarray(0,3).toString('hex')==='ffd8ff'||
      data.subarray(8,12).toString()==='WEBP',fail);
    result=await run(tess,['stdin','stdout','-l',lang],data);
  }else check(false,'请选择文本、HTML、Office、PDF 或图片');
  check(result.trim()&&!result.includes('\0')&&Buffer.byteLength(result)<=cap,'未识别到正文、内容无效或超过 512 KiB，扫描件请按页转为图片');
  return result.trim();
}

function external(ip){
  if(!isIPv4(ip))return false;
  const [a,b]=ip.split('.').map(Number);
  return ![0,10,127].includes(a)&&a<224&&!(a===100&&b>=64&&b<128)&&!(a===169&&b===254)&&
    !(a===172&&b>=16&&b<=31)&&!(a===192&&[0,88,168].includes(b))&&!(a===198&&[18,19,51].includes(b))&&!(a===203&&b===0);
}
export async function collect(raw){
  let u;try{u=new URL(raw);}catch{}
  check(typeof raw==='string'&&raw.length<1600&&u?.protocol==='https:'&&!u.port&&!u.username&&!u.password&&
    !u.search&&!u.hash&&hosts().includes(u.hostname),'请使用已允许的 HTTPS 域名，去掉账号、查询参数和片段');
  const signal=AbortSignal.timeout(12000);
  try{
    const ips=await Promise.race([lookup(u.hostname,{family:4,all:true}),
      new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error()),{once:true}))]);
    check(ips.length&&ips.every(a=>external(a.address)),'仅能采集公开网页');
    const response=await new Promise((resolve,reject)=>{
      const r=request(u,{agent:false,signal,family:4,lookup:(_name,_opts,cb)=>cb(null,ips[0].address,4),
        headers:{accept:'text/html,text/plain','accept-encoding':'identity','user-agent':'ClawPool-Knowledge/1'}},resolve);
      r.on('error',reject);r.end();
    });
    const kind=(response.headers['content-type']||'').split(';')[0].trim().toLowerCase();
    if(response.statusCode!==200||!['text/html','text/plain'].includes(kind)){
      response.destroy();check(false,'只支持直接返回正文的公开 HTML 或纯文本网页');
    }
    const chunks=[];let size=0;
    for await(const chunk of response){
      size+=chunk.length;check(size<=2097152,'网页超过 2 MiB');chunks.push(chunk);
    }
    return {url:u.href,body:await extract(kind==='text/html'?'page.html':'page.txt',Buffer.concat(chunks))};
  }catch(e){if(e.status)throw e;check(false,'网页读取失败，请检查域名、证书或网络');}
}
