import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { bundleWorkflowCode } from '@temporalio/worker';
import { UnrecoverableError } from 'bullmq';
import { createPoolServer } from '../../lib/http.mjs';
import { createPool, externalId, PermanentError, queueName, runJob, task } from '../pool.mjs';
import { enqueue, processJob, redisOptions } from '../bull.mjs';
import { activities, start, temporalOptions, workflowsPath } from '../temporal.mjs';

const input = {requestId: 'ticket-17', prompt: '仅回复联调成功'};
const token = 't'.repeat(48);

async function bind(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return createPool({POOL_URL: 'http://127.0.0.1:' + server.address().port, INTEGRATION_TOKEN: token});
}

test('reject malformed inputs and remote plaintext, keep credentials out of queue data', () => {
  for (const requestId of ['', 'hello/world', '_id', 'a'.repeat(65)])
    assert.throws(() => task({...input, requestId}), PermanentError);
  assert.throws(() => task({...input,prompt: 'x'.repeat(16001)}), PermanentError);
  assert.deepEqual(task({...input, token}), input);
  assert.throws(() => createPool({POOL_URL: 'http://pool.example', INTEGRATION_TOKEN: token}), PermanentError);
  assert.throws(() => temporalOptions({TEMPORAL_ADDRESS:'queue.example:7233'}), PermanentError);
  assert.throws(() => redisOptions({REDIS_URL:'redis://queue.example'}), PermanentError);
  assert.equal(redisOptions({REDIS_URL:'rediss://queue.example/1'}).tls.rejectUnauthorized,true);
  assert.equal(temporalOptions({TEMPORAL_ADDRESS:'queue.example:7233', TEMPORAL_TLS:'true'}).tls,true);
});

test('BullMQ and Temporal submitters use stable IDs, scoped data and duplicate policies', async () => {
  const id = externalId(input);
  const source = {...input, token};
  assert.notEqual(id, externalId({...input,prompt:'another task'}));
  const bull = await enqueue({add: async (name,data,options) => {
    assert.equal(name,'dispatchTask');
    assert.deepEqual(data,input);
    assert.equal(options.attempts,3);
    return {id: options.jobId};
  }},source);
  const workflow = await start({workflow:{start: async (name,options) => {
    assert.equal(name,'dispatchTask');
    assert.deepEqual(options.args,[input]);
    assert.equal(options.workflowId,id);
    assert.equal(options.workflowIdReusePolicy,'REJECT_DUPLICATE');
    assert.equal(options.workflowIdConflictPolicy,'USE_EXISTING');
  }}},source);
  assert.equal(bull.jobId,id);
  assert.equal(workflow.workflowId,id);
});

test('named queues isolate workflow IDs, retain legacy IDs and cannot come from submitted JSON', async () => {
  assert.equal(queueName({}), 'clawpool-v1');
  assert.equal(queueName({CONNECTOR_QUEUE: 'ops_A-2'}), 'ops_A-2');
  for (const name of ['', '_', 'bad:queue', '0'.repeat(65)])
    assert.throws(() => queueName({CONNECTOR_QUEUE: name}), PermanentError);
  assert.equal(externalId(input, 'clawpool-v1'), 'clawpool-bfcf0deb328cc57fbd042d6b4a09045845f8012e96090d2d5d40c09c435f9fc2');
  const data = {...input, CONNECTOR_QUEUE: 'wrong', taskQueue: 'wrong'};
  const ids = new Set([externalId(data)]);
  for (const name of ['department-one', 'department-two']) {
    const bull = await enqueue({name, add: async (_, payload, opts) => {
      assert.deepEqual(payload, input);
      return {id: opts.jobId};
    }}, data);
    const workflow = await start({workflow: {start: async (_, opts) => {
      assert.equal(opts.taskQueue, name);
      assert.deepEqual(opts.args, [input]);
    }}}, data, name);
    assert.equal(bull.jobId, workflow.workflowId);
    ids.add(bull.jobId);
  }
  assert.equal(ids.size, 3);
});

test('integration HTTP, duplicate submission, scoped routing and real lease completion', async t => {
  const {pool,server,fleet} = createPoolServer({
    file: ':memory:', workers:{mini:'w'.repeat(48)}, admin:'a'.repeat(48),
    integration:{token,agent:'reviewer',pin:'mini'}
  });
  const api = await bind(t, server);
  const temporal = activities(api);
  const id = await temporal.submit(input);
  assert.equal(await api.submit(input),id);
  assert.equal(await temporal.status(id),'queued');
  await assert.rejects(api.submit({...input,prompt:'changed'}), /409/);
  assert.equal(pool.get(id).pin,'mini');
  assert.equal(pool.get(id).agent,'reviewer');
  fleet.heartbeat({id:'mini', instance:'session', agents:['reviewer'], tags:[], slots:1, mock:false, cpu:1, memory:2, running:[],
    machine:{fingerprint:'f'.repeat(64),ready:true,gateway:true,agents:[{id:'reviewer'}],skills:[],checkedAt:Date.now()}});
  const {job} = pool.claim('mini');
  assert.equal(await temporal.status(id),'running');
  pool.finish({id:'mini',jobId:id,lease:job.lease,ok:true,output:'private'});
  assert.deepEqual(await processJob(api,{data:input}),{id,status:'succeeded'});
  assert.equal(pool.state().jobs.length,1);
  const canceled = {...input,requestId:'stop-1'};
  const canceledId = await api.submit(canceled);
  pool.action(canceledId,'cancel');
  await assert.rejects(temporal.status(canceledId),err => err.nonRetryable && /cancelled/.test(err.message));
  await assert.rejects(processJob(api,{data:canceled}),UnrecoverableError);
});

test('no redirects, retryable errors do not leak credentials, bounded poll', async t => {
  let calls = 0;
  const api = await bind(t,createServer((req,res) => {
    req.resume();
    calls++;
    res.writeHead(calls === 1 ? 302 : 503,{Location:'/do-not-follow'});
    res.end(token);
  }));
  await assert.rejects(api.submit(input),PermanentError);
  assert.equal(calls,1);
  await assert.rejects(api.submit(input),err => !(err instanceof PermanentError) &&
    /503/.test(err.message) && !err.message.includes(token));
  const waiting = {submit:async ()=>'abc', status:async ()=>'queued'};
  await assert.rejects(runJob(waiting,input,{pollMs:2,timeoutMs:5}),/超时/);
});

test('Temporal SDK bundles the deterministic workflow without embedding the HTTP client', async () => {
  const {code} = await bundleWorkflowCode({workflowsPath});
  assert.match(code,/dispatchTask/);
  assert.doesNotMatch(code,/INTEGRATION_TOKEN/);
});
