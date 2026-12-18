// Run as a Paperclip process adapter. Only explicit assigned tasks are forwarded.
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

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
    method: options.body ? 'POST' : 'GET', body: JSON.stringify(options.body),
    headers:{authorization:'Bearer '+token,'content-type':'application/json',...options.headers},
    redirect:'error', signal:AbortSignal.timeout(10000)
  });
  if (!r.ok) throw Error('上游服务拒绝请求，HTTP ' + r.status);
  return r.json();
}

export async function run(env, pollMs=2000) {
  const { PAPERCLIP_TASK_ID:task, PAPERCLIP_AGENT_ID:owner, PAPERCLIP_COMPANY_ID:company,
    PAPERCLIP_API_URL:api, PAPERCLIP_API_KEY:apiKey, POOL_URL:base, INTEGRATION_TOKEN:key } = env;
  if (!task) return '本次唤醒没有指定工单，未提交任务。';
  if (!/^[a-zA-Z0-9_-]+$/.test(task) || !owner || !company) throw Error('工单身份不完整');
  const root = endpoint(api).replace(/\/api$/,'');
  const issue = await json(root+'/api/issues/'+task, apiKey);
  if (issue.id !== task || issue.companyId !== company || issue.assigneeAgentId !== owner ||
      !['todo','in_progress'].includes(issue.status)) throw Error('工单归属或状态不符合派发条件');
  const url = endpoint(base)+'/api/integration/jobs';
  const prompt = [issue.title,issue.description].filter(Boolean).join('\n\n');
  const requestId = createHash('sha256').update(JSON.stringify([company,owner,task,prompt])).digest('hex');
  const {id} = await json(url,key,{body:{prompt},headers:{'idempotency-key':requestId}});
  const until = Date.now() + 360_000;
  while (Date.now() < until) {
    const result = await json(url+'/'+encodeURIComponent(id),key);
    if (result.status === 'succeeded') return result.output;
    if (result.status !== 'queued' && result.status !== 'running') throw Error('请在控制台检查任务 '+id+' · '+result.status);
    await sleep(pollMs);
  }
  throw Error('等待超时，集群任务可能仍在运行，请核查 '+id);
}

if (import.meta.main) {
  try { console.log(await run(process.env)); }
  catch (error) { console.error(error.message); process.exitCode=1; }
}
