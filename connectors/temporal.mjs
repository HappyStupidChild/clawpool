import { fileURLToPath } from 'node:url';
import { ApplicationFailure, Client, Connection, WorkflowExecutionAlreadyStartedError } from '@temporalio/client';
import { createPool, defaultQueue, externalId, local, PermanentError, queueName, readTask, reportError, task } from './pool.mjs';

export const workflowsPath = fileURLToPath(new URL('./workflow.cjs', import.meta.url));

export function temporalOptions(env = process.env) {
  const address = env.TEMPORAL_ADDRESS || '127.0.0.1:7233';
  const parts = /^([a-z0-9.-]+|\[::1\]):([1-9]\d{0,4})$/i.exec(address);
  if (!parts || Number(parts[2]) > 65535) throw new PermanentError('TEMPORAL_ADDRESS 应为 主机:端口');
  const tls = env.TEMPORAL_TLS === 'true';
  if (!tls && (!local(parts[1]) || env.TEMPORAL_API_KEY))
    throw new PermanentError('远程 Temporal 和 API 密钥要求 TEMPORAL_TLS=true');
  return {address, tls, ...(env.TEMPORAL_API_KEY && {apiKey: env.TEMPORAL_API_KEY})};
}

export function activities(api) {
  function wrap(method) {
    return async arg => {
      try { return await method(arg); }
      catch (err) {
        if (err instanceof PermanentError) throw ApplicationFailure.nonRetryable(err.message, 'PoolRejected');
        throw err;
      }
    };
  }
  return {submit: wrap(api.submit), status: wrap(api.status)};
}

export async function start(client, data, taskQueue = defaultQueue) {
  const input = task(data);
  const workflowId = externalId(input, taskQueue);
  try {
    await client.workflow.start('dispatchTask', {
      taskQueue, workflowId, args: [input],
      workflowIdReusePolicy: 'REJECT_DUPLICATE', workflowIdConflictPolicy: 'USE_EXISTING'
    });
  } catch (err) {
    if (!(err instanceof WorkflowExecutionAlreadyStartedError)) throw err;
    // Same input already completed in this namespace. Keep the original run.
  }
  return {workflowId};
}

async function main(command) {
  const options = temporalOptions();
  const taskQueue = queueName();
  const namespace = process.env.TEMPORAL_NAMESPACE || 'default';
  if (command === 'submit') {
    const input = await readTask();
    const connection = await Connection.connect(options);
    try { console.log(JSON.stringify(await start(new Client({connection, namespace}), input, taskQueue))); }
    finally { await connection.close(); }
  } else if (command === 'worker') {
    const api = createPool();
    const { Worker, NativeConnection } = await import('@temporalio/worker');
    const connection = await NativeConnection.connect(options);
    try {
      const worker = await Worker.create({
        connection, namespace, taskQueue, workflowsPath, activities: activities(api),
        maxConcurrentActivityTaskExecutions: 4
      });
      await worker.run();
    } finally { await connection.close(); }
  } else throw new PermanentError('请选择 worker 或 submit');
}

if (import.meta.main) main(process.argv[2]).catch(reportError);
