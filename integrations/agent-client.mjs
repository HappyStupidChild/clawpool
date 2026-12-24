// Scoped application API only. No session cookies, redirects, automatic resubmits or privileged routes.
import {setTimeout as sleep} from 'node:timers/promises';
import {clientError,validAppId,validBoundAppId,validSubmission,validFormSubmission,validFormFields,validReceiptQuery,receiptResult,submissionQuota} from '../lib/mcp.mjs';
import {outputWarning} from '../lib/protocol.mjs';

export class ClientFault extends Error {
  constructor(message,status) { super(message); this.status=status; }
}
const valid=(x,why='控制端响应不符合应用接口约定')=>{ if(!x) throw new ClientFault(why); };
const obj=x=>x!==null && typeof x==='object' && !Array.isArray(x);
const int=x=>Number.isSafeInteger(x)&&x>=0;
const live=['queued','pending','running'];
const statuses=[...live,'succeeded','failed','review','cancelled'];

function catalog(data,appId) {
  if(appId!==undefined)valid(data.appId===appId,'能力清单未确认指定的应用 ID，请核对应用入口和控制端版本');
  const {capabilities,limits,expiresAt,demo}=data;
  valid(!Object.hasOwn(data,'submissionsPaused')||typeof data.submissionsPaused==='boolean');
  valid(Array.isArray(capabilities) && obj(limits) && int(expiresAt) && typeof demo==='boolean');
  const {dailyLimit,maxActive,today,active}=limits;
  valid([dailyLimit,maxActive,today,active].every(int)&&dailyLimit>0&&dailyLimit<=100000&&maxActive>0&&maxActive<=1000);
  let quota;
  if(Object.hasOwn(data,'quota')){
    const q=data.quota;
    valid(obj(q)&&int(q.checkedAt)&&q.checkedAt<expiresAt&&int(q.dailyResetAt));
    quota=submissionQuota(limits,q.checkedAt);
    valid(q.dailyResetAt===quota.dailyResetAt&&q.dailyRemaining===quota.dailyRemaining&&
      q.activeRemaining===quota.activeRemaining&&Array.isArray(q.blockers)&&
      q.blockers.length===quota.blockers.length&&q.blockers.every((v,i)=>v===quota.blockers[i]),
      '配额与用量不一致，请重新查询能力清单');
  }
  const ids=new Set();
  return {...(appId!==undefined?{appId}:{}),capabilities:capabilities.map(c=>{
    valid(obj(c));
    const {id,description,availability,approval,desktop,timeoutSec}=c;
    valid(validAppId(id)&&!ids.has(id.toLowerCase())&&typeof description==='string'&&['ready','busy','unavailable'].includes(availability)&&
      typeof approval==='boolean'&&typeof desktop==='boolean'&&(!desktop||approval)&&int(timeoutSec)&&timeoutSec>0);
    ids.add(id.toLowerCase());
    const result={id,description,availability,approval,desktop,timeoutSec};
    if(Object.hasOwn(c,'form')){
      const f=c.form;
      valid(obj(f)&&int(f.version)&&f.version>0&&['optional','required'].includes(f.mode)&&typeof f.stale==='boolean',
        '表单版本或策略异常，请重新读取清单');
      const details=!f.stale&&appId!==undefined;
      valid(details?validFormFields(f.fields):!Object.hasOwn(f,'fields'),'请核对绑定的表单字段');
      result.form={version:f.version,mode:f.mode,stale:f.stale,...(details?{fields:f.fields}:{})};
    }
    return result;
  }),limits:{dailyLimit,maxActive,today,active},...(quota?{quota}:{}),
    ...(data.submissionsPaused?{submissionsPaused:true}:{}),expiresAt,demo};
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

async function decode(response,token,bound) {
  if(!response.ok) {
    await response.body?.cancel();
    if(bound&&response.status===403)throw new ClientFault('HTTP 403 · 请核对应用 ID、令牌归属和能力授权',403);
    if(bound&&response.status===404)throw new ClientFault('HTTP 404 · 请核对应用绑定入口、控制端版本和任务 ID',404);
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
  const {CLAWPOOL_URL:base,CLAWPOOL_APP_TOKEN:token,CLAWPOOL_EXPECT_APP_ID:appId}=env;
  const u=typeof base==='string'&&URL.parse(base);
  const loopback=['127.0.0.1','[::1]','localhost'].includes(u?.hostname);
  valid(u&&[u.origin,u.origin+'/'].includes(base)&&u.port!=='0'&&
    (u.protocol==='https:' || (u.protocol==='http:'&&loopback)),
    '请将 CLAWPOOL_URL 设为应用入口的 HTTPS 根地址。HTTP 仅允许本机回环地址');
  valid(process.env.NODE_TLS_REJECT_UNAUTHORIZED!=='0' && env.NODE_TLS_REJECT_UNAUTHORIZED!=='0',
    '请启用 TLS 证书校验');
  valid(typeof token==='string' && /^cp_[A-Za-z0-9_-]{43}$/.test(token),'请配置 CLAWPOOL_APP_TOKEN 应用令牌');
  if(appId!==undefined || Object.hasOwn(env,'CLAWPOOL_EXPECT_APP_ID'))
    valid(validBoundAppId(appId),'请核对 CLAWPOOL_EXPECT_APP_ID 或 --app-id 指定的应用 ID');
  // Keep reads, retries and writes on the same binding even if the environment changes.
  const api=u.origin+'/api/v1/'+(appId===undefined?'':'apps/'+appId+'/');
  async function request(path,body,timeoutMs=10000) {
    try {
      const timeout=AbortSignal.timeout(timeoutMs);
      const response=await fetch(api+path,{
        method:body?'POST':'GET',redirect:'error',credentials:'omit',
        signal:signal?AbortSignal.any([signal,timeout]):timeout,
        headers:{authorization:'Bearer '+token,accept:'application/json',...(body?{'content-type':'application/json'}:{})},
        body:body&&JSON.stringify(body)
      });
      return await decode(response,token,appId!==undefined);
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
  const capabilities=async()=>catalog(await request('capabilities'),appId);
  return {
    capabilities,
    // This is a read-only check for a new business request. Never gate an
    // existing receipt or an explicit same-ID recovery on the latest quota.
    async capacity(capability){
      valid(validAppId(capability),'请检查能力 ID');
      const data=await capabilities();
      const cap=data.capabilities.find(item=>item.id===capability);
      valid(cap,'请核对绑定的能力与应用授权');
      const {availability,approval}=cap;
      const {dailyRemaining,activeRemaining,blockers}=data.quota??submissionQuota(data.limits,0);
      const reasons=[];
      if(cap.form?.mode==='required'&&(appId===undefined||cap.form.stale))reasons.push('需要有效表单和绑定的应用 ID');
      if(data.submissionsPaused)reasons.push('应用已暂停新单，仍可核对原回执');
      if(!dailyRemaining)reasons.push('今日额度已用完，UTC 零点重置');
      if(!activeRemaining)reasons.push('未完成任务已达上限，请先核对待审批、排队和执行中的任务');
      if(availability!=='ready')reasons.push('能力繁忙或暂不可用');
      return {...(appId!==undefined?{appId}:{}),capability,availability,approval,...(cap.form?{form:cap.form}:{}),demo:data.demo,expiresAt:data.expiresAt,
        ...(data.submissionsPaused?{submissionsPaused:true}:{}),
        ready:!reasons.length,reason:reasons.join('。')||'本次检查通过，提交时将重新核对额度',
        dailyRemaining,activeRemaining,blockers,...(data.quota?{checkedAt:data.quota.checkedAt,dailyResetAt:data.quota.dailyResetAt}:{})};
    },
    ...(appId===undefined?{}:{async submitForm(args){
      valid(validFormSubmission(args),'请检查绑定能力、请求号、版本和字段');
      const body=structuredClone(args);
      valid(!JSON.stringify(body).includes(token),'请移除应用令牌');
      return job(await request('jobs',body),body);
    }}),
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
      const warnings=Object.hasOwn(body,'includeOutputWarnings')&&body.includeOutputWarnings;
      const result=receiptResult(await request('receipts',{requestIds,...(warnings?{includeOutputWarnings:true}:{})}),requestIds,warnings);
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
