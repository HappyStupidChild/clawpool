// Scoped application API only. No session cookies, redirects, automatic resubmits or privileged routes.
import {setTimeout as sleep} from 'node:timers/promises';
import {clientError,validAppId,validSubmission,validReceiptQuery,receiptResult} from '../lib/mcp.mjs';
import {outputWarning} from '../lib/protocol.mjs';

export class ClientFault extends Error {
  constructor(message,status) { super(message); this.status=status; }
}
const valid=(x,why='控制端响应不符合应用接口约定')=>{ if(!x) throw new ClientFault(why); };
const obj=x=>x!==null && typeof x==='object' && !Array.isArray(x);
const int=x=>Number.isSafeInteger(x)&&x>=0;
const live=['queued','pending','running'];
const statuses=[...live,'succeeded','failed','review','cancelled'];

function catalog(data) {
  const {capabilities,limits,expiresAt,demo}=data;
  valid(Array.isArray(capabilities) && obj(limits) && int(expiresAt) && typeof demo==='boolean');
  const {dailyLimit,maxActive,today,active}=limits;
  valid([dailyLimit,maxActive,today,active].every(int));
  return {capabilities:capabilities.map(c=>{
    valid(obj(c));
    const {id,description,availability,approval,desktop,timeoutSec}=c;
    valid(validAppId(id)&&typeof description==='string'&&['ready','busy','unavailable'].includes(availability)&&
      typeof approval==='boolean'&&typeof desktop==='boolean'&&int(timeoutSec));
    return {id,description,availability,approval,desktop,timeoutSec};
  }),limits:{dailyLimit,maxActive,today,active},expiresAt,demo};
}
function job(data,expected) {
  const {id,capability,requestId,status,createdAt,updatedAt,reason,output,duplicate}=data;
  valid([id,capability,requestId].every(validAppId) && statuses.includes(status) && int(createdAt) && int(updatedAt) &&
    typeof reason==='string' && typeof output==='string' && (duplicate===undefined||typeof duplicate==='boolean'));
  valid(typeof expected==='string'?expected===id:expected.capability===capability&&expected.requestId===requestId,
    '响应和请求不匹配，请核对任务');
  valid(!Object.hasOwn(data,'outputWarning') ||
    (status==='succeeded' && ['truncated','omitted','invalid','empty'].includes(data.outputWarning)),
    '结果警告无法识别，请停止自动处理并人工核查');
  // The marker also covers stored jobs and controllers from before outputWarning.
  const warning=status==='succeeded' && (data.outputWarning || outputWarning(output));
  return {id,capability,requestId,status,createdAt,updatedAt,reason,output,
    ...(warning?{outputWarning:warning}:{}),...(duplicate===undefined?{}:{duplicate})};
}

async function decode(response,token) {
  if(!response.ok) {
    await response.body?.cancel();
    throw new ClientFault('HTTP '+response.status+' · '+clientError(response),response.status);
  }
  if(!response.body || response.headers.get('content-type')?.split(';')[0].trim()!=='application/json') {
    await response.body?.cancel();
    throw new ClientFault('应用接口没有返回 JSON，检查站点和代理配置');
  }
  let size=0;
  const chunks=[];
  for await(const chunk of response.body) {
    size+=chunk.length;
    valid(size<=1024*1024,'控制端响应过大，请核对应用入口');
    chunks.push(chunk);
  }
  const raw=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));
  const value=JSON.parse(raw);
  valid(obj(value)&&!JSON.stringify(value).includes(token));
  return value;
}

export function appClient(env=process.env,signal) {
  const {CLAWPOOL_URL:base,CLAWPOOL_APP_TOKEN:token}=env;
  const u=typeof base==='string'&&URL.parse(base);
  const loopback=['127.0.0.1','[::1]','localhost'].includes(u?.hostname);
  valid(u&&[u.origin,u.origin+'/'].includes(base)&&u.port!=='0'&&
    (u.protocol==='https:' || (u.protocol==='http:'&&loopback)),
    '请将 CLAWPOOL_URL 设为应用入口的 HTTPS 根地址。HTTP 仅允许本机回环地址');
  valid(process.env.NODE_TLS_REJECT_UNAUTHORIZED!=='0' && env.NODE_TLS_REJECT_UNAUTHORIZED!=='0',
    '请启用 TLS 证书校验');
  valid(typeof token==='string' && /^cp_[A-Za-z0-9_-]{43}$/.test(token),'请配置 CLAWPOOL_APP_TOKEN 应用令牌');
  async function request(path,body,timeoutMs=10000) {
    try {
      const timeout=AbortSignal.timeout(timeoutMs);
      const response=await fetch(u.origin+'/api/v1/'+path,{
        method:body?'POST':'GET',redirect:'error',credentials:'omit',
        signal:signal?AbortSignal.any([signal,timeout]):timeout,
        headers:{authorization:'Bearer '+token,accept:'application/json',...(body?{'content-type':'application/json'}:{})},
        body:body&&JSON.stringify(body)
      });
      return await decode(response,token);
    } catch(e) {
      if(e instanceof ClientFault) throw e;
      throw new ClientFault('请求未获确认，请检查网络、地址和证书。提交超时时保留原请求号及内容，切勿换号重发');
    }
  }
  function requireJob(id) { valid(validAppId(id),'任务 ID 无效'); }
  async function read(id,timeoutMs) {
    requireJob(id);
    return job(await request('jobs/'+id,undefined,timeoutMs),id);
  }
  return {
    async capabilities(){ return catalog(await request('capabilities')); },
    async submit(args){
      valid(validSubmission(args),'请检查能力 ID、请求号和正文，正文须为 1 到 16000 个 UTF-16 码元');
      const {capability,requestId,prompt}=args;
      valid(!prompt.includes(token),'请从任务中移除应用令牌');
      return job(await request('jobs',{capability,requestId,prompt}),args);
    },
    async get(id){ return read(id); },
    async cancel(id){ requireJob(id); return job(await request('jobs/'+id+'/cancel',{}),id); },
    async receipts(body){
      valid(validReceiptQuery(body),'只接受 1 至 50 个不同的原请求号，区分大小写，请勿包含令牌');
      const requestIds=[...body.requestIds];
      const result=receiptResult(await request('receipts',{requestIds}),requestIds);
      valid(result,'回执与请求不匹配，请核对原请求，勿自动重投');
      return result;
    },
    async wait(id,seconds=30){
      valid(int(seconds)&&seconds>=1&&seconds<=120,'等待时长仅限 1 到 120 秒的整数');
      const until=performance.now()+seconds*1000;
      let current=await read(id,Math.min(10000,seconds*1000));
      while(live.includes(current.status)){
        const left=until-performance.now();
        if(left<=0) break;
        await sleep(Math.min(left,2000),undefined,{signal});
        const budget=Math.floor(until-performance.now());
        if(budget<100) break;
        current=await read(id,Math.min(10000,budget));
      }
      return current;
    }
  };
}
