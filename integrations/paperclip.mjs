// Run as a Paperclip process adapter. Only explicit assigned tasks are forwarded.
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { outputWarning } from '../lib/protocol.mjs';

function endpoint(raw) {
  const u = new URL(raw);
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
  if (u.username || u.password || u.search || u.hash ||
    !(u.protocol === 'https:' || (local && u.protocol === 'http:'))) throw Error('仅允许 HTTPS 或本机 HTTP');
  return u.href.replace(/\/$/,'');
}
async function json(url, token, options={}) {
  if (!token) throw Error('缺少 API 密钥');
  const r = await fetch(url, {
    method: options.method ?? (options.body ? 'POST' : 'GET'), body: JSON.stringify(options.body),
    headers:{authorization:'Bearer '+token,'content-type':'application/json',...options.headers},
    redirect:'error', signal:AbortSignal.timeout(10000)
  });
  if (r.status===404 && options.optional) return null;
  if (!r.ok) throw Error('上游服务拒绝请求，HTTP ' + r.status);
  return r.json();
}

export async function run(env, pollMs=2000) {
  const { PAPERCLIP_TASK_ID:task, PAPERCLIP_AGENT_ID:owner, PAPERCLIP_COMPANY_ID:company,
    PAPERCLIP_API_URL:api, PAPERCLIP_API_KEY:apiKey, POOL_URL:base, INTEGRATION_TOKEN:key } = env;
  if (!task) return '本次唤醒没有指定工单，未提交任务。';
  if (!/^[a-zA-Z0-9_-]+$/.test(task) || !owner || !company) throw Error('工单身份不完整');
  const root = endpoint(api).replace(/\/api$/,'');
  const write = env.PAPERCLIP_WRITEBACK==='document';
  if (env.PAPERCLIP_WRITEBACK && !write) throw Error('PAPERCLIP_WRITEBACK 仅支持 document');
  if (write && !/^[a-zA-Z0-9_-]{1,128}$/.test(env.PAPERCLIP_RUN_ID??'')) throw Error('回写缺少有效运行 ID');
  const address = root+'/api/issues/'+task;
  const headers = {'X-Paperclip-Run-Id':env.PAPERCLIP_RUN_ID};
  const read = async ()=>{
    const issue = await json(address, apiKey);
    if (issue.id!==task || issue.companyId!==company || issue.assigneeAgentId!==owner ||
      !['todo','in_progress'].includes(issue.status)) throw Error('工单归属或状态不符合派发条件');
    return [issue.title,issue.description].filter(Boolean).join('\n\n');
  };
  const prompt = await read();
  if (write) {
    await json(address+'/checkout',apiKey,{headers,body:{agentId:owner,expectedStatuses:['todo','in_progress']}});
    if (await read()!==prompt) throw Error('领取后工单内容已变化，已停止派单');
  }
  const url = endpoint(base)+'/api/integration/jobs';
  const requestId = createHash('sha256').update(JSON.stringify([company,owner,task,prompt])).digest('hex');
  const {id} = await json(url,key,{body:{prompt},headers:{'idempotency-key':requestId}});
  const until = Date.now() + 360_000;
  while (Date.now() < until) {
    const result = await json(url+'/'+encodeURIComponent(id),key);
    if (result.status === 'succeeded') {
      if (result.id!==id || typeof result.output!=='string') throw Error('集成结果无效');
      if (Object.hasOwn(result,'outputWarning') || outputWarning(result.output))
        throw Error('任务已执行，结果有警告，已停止输出和回写。请人工核查，勿自动重投。');
      if (!write) return result.output;
      if (await read()!==prompt) throw Error('工单内容已变化，未回写');
      const docKey='clawpool-'+requestId.slice(0,24);
      const dest=address+'/documents/'+docKey;
      // The result must be plain text, not executable Markdown or an agent mention.
      const safe=result.output.replaceAll('@','＠').replaceAll('\r','').replace(/^/gm,'    ');
      const body='ClawPool 任务 '+id+'\n\n'+safe;
      if (Buffer.byteLength(body)>500000) throw Error('结果过大，未回写');
      const previous=await json(dest,apiKey,{optional:true});
      // Never provide baseRevisionId. Concurrent creates cannot overwrite an existing document.
      const saved=previous??await json(dest,apiKey,{headers,method:'PUT',body:{
        title:'ClawPool 执行结果',format:'markdown',body
      }});
      if (saved?.key!==docKey || saved.body!==body) throw Error('回写文档存在冲突，请人工核对');
      return '工单结果已保存到 '+docKey;
    }
    if (result.status !== 'queued' && result.status !== 'running') throw Error('请在控制台检查任务 '+id+' · '+result.status);
    await sleep(pollMs);
  }
  throw Error('等待超时，集群任务可能仍在运行，请核查 '+id);
}

if (import.meta.main) {
  try { console.log(await run(process.env)); }
  catch (error) { console.error(error.message); process.exitCode=1; }
}
