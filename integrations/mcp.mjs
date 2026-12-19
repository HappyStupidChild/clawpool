// MCP stdio adapter. Keep stdout exclusively for one JSON-RPC object per UTF-8 line.
import {once} from 'node:events';
import {appClient,ClientFault} from './agent-client.mjs';
import {dispatchMcp} from '../lib/mcp.mjs';

const maxFrame=256*1024;
const active=new Map();
const decoder=new TextDecoder('utf-8',{fatal:true});
let initialized=false,ready=false;

const stop=()=>{ for(const {controller} of active.values()) controller.abort(); };
function send(msg) {
  if(msg!==null && !process.stdout.destroyed) process.stdout.write(JSON.stringify(msg)+'\n');
}
const reject=(id,code,message)=>send({jsonrpc:'2.0',id,error:{code,message}});

async function frame(bytes) {
  let msg;
  try { msg=JSON.parse(decoder.decode(bytes)); }
  catch { reject(null,-32700,'Parse error'); return; }
  const {id,method,params}=msg??{};
  const identifiable=typeof id==='string'||Number.isSafeInteger(id);
  if(msg?.jsonrpc==='2.0' && id===undefined) {
    if(method==='notifications/cancelled') active.get(params?.requestId)?.controller.abort();
    if(method==='notifications/initialized' && initialized) ready=true;
    return;
  }
  if(!identifiable || msg.jsonrpc!=='2.0'||typeof method!=='string'){
    reject(null,-32600,'Invalid request');
    return;
  }
  if(active.has(id)){ reject(null,-32600,'Duplicate request ID'); return; }
  if(method==='initialize') {
    if(initialized){ reject(id,-32600,'Already initialized'); return; }
    const rpc=await dispatchMcp(msg,appClient());
    if(rpc?.result) initialized=true;
    send(rpc);
    return;
  }
  const modern=params?._meta?.['io.modelcontextprotocol/protocolVersion']!==undefined;
  if(!modern && !ready && !['ping','server/discover'].includes(method)){
    reject(id,-32000,'Initialize the MCP client first');
    return;
  }
  if(active.size>=16){ reject(id,-32000,'Too many simultaneous requests'); return; }
  const controller=new AbortController();
  const finished=dispatchMcp(msg,appClient(process.env,controller.signal))
    .then(rpc=>{if(!controller.signal.aborted) send(rpc);})
    .catch(()=>{if(!controller.signal.aborted) reject(id,-32603,'Internal error');})
    .finally(()=>active.delete(id));
  active.set(id,{controller,finished});
}

async function serve(){
  appClient(); // Validate configuration before accepting messages, without contacting a controller.
  process.stdout.on('error',()=>{stop();process.stdin.destroy();});
  const frameBytes=Buffer.allocUnsafe(maxFrame);
  let used=0,overflow=false;
  for await(const chunk of process.stdin){
    let start=0;
    while(start<chunk.length){
      const end=chunk.indexOf(10,start);
      const segment=chunk.subarray(start,end<0?chunk.length:end);
      if(used+segment.length>maxFrame) overflow=true;
      if(!overflow) used+=segment.copy(frameBytes,used);
      if(end<0) break;
      if(overflow) reject(null,-32600,'Frame too large');
      else if(used) await frame(frameBytes.subarray(0,used));
      if(process.stdout.writableNeedDrain) await once(process.stdout,'drain');
      start=end+1;
      used=0;
      overflow=false;
    }
  }
  // An incomplete final line never creates a job. Allow fast replies to drain on normal EOF.
  const timer=setTimeout(stop,750).unref();
  await Promise.all([...active.values()].map(x=>x.finished));
  clearTimeout(timer);
}
try { await serve(); }
catch(e) {
  stop();
  console.error(e instanceof ClientFault?e.message:'MCP 传输中断，请检查客户端');
  process.exitCode=1;
}
