import { Queue, Worker, UnrecoverableError } from 'bullmq';
import { createPool, externalId, local, PermanentError, queueName, readTask, reportError, runJob, task } from './pool.mjs';

const warn = () => console.error('Redis 连接异常，请检查 REDIS_URL 与服务状态');

export function redisOptions(env = process.env, worker = false) {
  let u;
  try { u = new URL(env.REDIS_URL || 'redis://127.0.0.1:6379/0'); }
  catch { throw new PermanentError('REDIS_URL 格式无效'); }
  if (!(u.protocol === 'rediss:' || (u.protocol === 'redis:' && local(u.hostname))) ||
      u.search || u.hash || !/^\/?\d*$/.test(u.pathname))
    throw new PermanentError('远程 Redis 连接须使用 rediss，路径只能指定数据库编号');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  return {
    host, port: Number(u.port || 6379), db: Number(u.pathname.slice(1) || 0),
    ...(u.username && {username: decodeURIComponent(u.username)}),
    ...(u.password && {password: decodeURIComponent(u.password)}),
    ...(u.protocol === 'rediss:' && {tls: {rejectUnauthorized: true}}),
    connectTimeout: 5000,
    maxRetriesPerRequest: worker ? null : 1,
    ...(!worker && {retryStrategy: attempts => attempts <= 2 ? 500 : null})
  };
}

export async function enqueue(queue, input) {
  const data = task(input);
  const retention = {age: 86400, count: 1000};
  const job = await queue.add('dispatchTask', data, {
    jobId: externalId(data, queue.name),
    attempts: 3, backoff: {type: 'exponential', delay: 2000},
    removeOnComplete: retention, removeOnFail: retention
  });
  return {jobId: job.id};
}

export async function processJob(api, job) {
  try { return await runJob(api, job.data); }
  catch (err) {
    if (err instanceof PermanentError) throw new UnrecoverableError(err.message);
    throw err;
  }
}

async function main(command) {
  const name = queueName();
  if (command === 'submit') {
    const input = await readTask();
    const queue = new Queue(name, {connection: redisOptions()});
    queue.on('error', warn);
    try { console.log(JSON.stringify(await enqueue(queue, input))); }
    finally { await queue.close(); }
  } else if (command === 'worker') {
    const api = createPool();
    const worker = new Worker(name, job => processJob(api, job), {
      connection: redisOptions(process.env, true), concurrency: 4
    });
    worker.on('error', warn);
    worker.on('ready', () => console.log('BullMQ 已连接，等待任务'));
    worker.on('completed', (job, result) => console.log(JSON.stringify({jobId: job.id, ...result})));
    worker.on('failed', (job, error) => console.error(JSON.stringify({
      jobId: job?.id, attempts: job?.attemptsMade,
      message: error instanceof UnrecoverableError ? error.message : '执行异常，按队列策略重试或标记失败'
    })));
    const close = () => worker.close().catch(reportError);
    process.once('SIGINT', close);
    process.once('SIGTERM', close);
  } else throw new PermanentError('请选择 worker 或 submit');
}

if (import.meta.main) main(process.argv[2]).catch(reportError);
