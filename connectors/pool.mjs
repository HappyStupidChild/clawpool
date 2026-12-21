import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

export class PermanentError extends Error {}
const validId = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(value);
export const local = hostname => ['localhost', '127.0.0.1', '[::1]'].includes(hostname);

export const defaultQueue = 'clawpool-v1';

export function queueName(env = process.env) {
  const name = env.CONNECTOR_QUEUE ?? defaultQueue;
  if (!validId(name)) throw new PermanentError('CONNECTOR_QUEUE 须为 1–64 个英文字母、数字、短横线或下划线，首位为字母或数字');
  return name;
}

export function task(input) {
  const { requestId, prompt } = input || {};
  if (!validId(requestId)) throw new PermanentError('请求号须为 1–64 个英文字母、数字、短横线或下划线，首位为字母或数字');
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.includes('\0') || prompt.length > 16000)
    throw new PermanentError('任务正文须为非空文本，最多 16000 个 UTF-16 码元');
  return {requestId, prompt};
}

// The queue distinguishes changed payloads. ClawPool rejects a different payload
// under a previously used request ID instead of silently discarding the request.
export function externalId(input, queue = defaultQueue) {
  // Temporal workflow IDs are unique across the entire namespace, regardless
  // of task queue. Preserve IDs of jobs submitted before named queues existed.
  const payload = queue === defaultQueue ? task(input) : [queue, task(input)];
  return 'clawpool-' + createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export async function readTask() {
  if (process.stdin.isTTY) throw new PermanentError('请用管道或重定向输入包含 requestId 和 prompt 的 JSON 对象');
  let text = '';
  for await (const part of process.stdin.setEncoding('utf8')) {
    text += part;
    if (text.length > 128000) throw new PermanentError('输入过长');
  }
  let parsed;
  try { parsed = JSON.parse(text); }
  catch { throw new PermanentError('标准输入应是一个 JSON 对象'); }
  return task(parsed);
}

export function createPool({POOL_URL, INTEGRATION_TOKEN} = process.env) {
  let base;
  try { base = new URL(POOL_URL); } catch { throw new PermanentError('请配置 POOL_URL'); }
  if (base.username || base.password || base.search || base.hash ||
      !(base.protocol === 'https:' || (base.protocol === 'http:' && local(base.hostname))))
    throw new PermanentError('POOL_URL 只允许 HTTPS 或本机 HTTP，不能包含登录信息或参数');
  if (!/^[A-Za-z0-9_-]{32,256}$/.test(INTEGRATION_TOKEN || ''))
    throw new PermanentError('请设置独立的 INTEGRATION_TOKEN');
  const url = base.href.replace(/\/$/, '') + '/api/integration/jobs';

  async function request(id, item) {
    const headers = {authorization: 'Bearer ' + INTEGRATION_TOKEN};
    if (item) {
      headers['content-type'] = 'application/json';
      headers['idempotency-key'] = item.requestId;
    }
    let response;
    try {
      response = await fetch(id ? url + '/' + id : url, {
        method: item ? 'POST' : 'GET', headers,
        body: item ? JSON.stringify({prompt: item.prompt}) : undefined,
        redirect: 'manual', signal: AbortSignal.timeout(10000)
      });
    } catch { throw Error('ClawPool 网络异常或请求超时'); }
    if (!response.ok) {
      await response.body?.cancel();
      const Failure = [408,425,429].includes(response.status) || response.status >= 500 ? Error : PermanentError;
      throw new Failure('ClawPool HTTP ' + response.status);
    }
    let result;
    try { result = await response.json(); }
    catch { throw Error('ClawPool 响应不完整'); }
    if (!validId(result?.id) || (id && result.id !== id)) throw new PermanentError('ClawPool 返回无效任务 ID');
    return result;
  }
  return {
    async submit(input) { return (await request(null, task(input))).id; },
    async status(id) {
      if (!validId(id)) throw new PermanentError('任务 ID 不合法');
      const {status} = await request(id);
      // Never copy prompts or model output from the HTTP response into queue logs/history.
      if (['queued','running','succeeded'].includes(status)) return status;
      if (['cancelled','failed','review'].includes(status)) throw new PermanentError('请核查任务 ' + id + ' · ' + status);
      throw new PermanentError('任务状态无效');
    }
  };
}

export async function runJob(api, input, {pollMs = 5000, timeoutMs = 600000, signal} = {}) {
  const id = await api.submit(input);
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    signal?.throwIfAborted();
    const status = await api.status(id);
    if (status === 'succeeded') return {id, status};
    await sleep(pollMs, undefined, {signal});
  }
  throw new PermanentError('等待超时，任务可能仍在执行，请核查 ' + id);
}

export function reportError(error) {
  console.error(error instanceof PermanentError ? error.message : '连接器异常，请检查依赖服务、凭据和队列配置');
  process.exitCode = 1;
}
