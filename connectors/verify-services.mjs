// This acceptance run always owns its controller, Redis and Temporal server.
// Only the Mac's inventory, heartbeat and execution result are fixtures.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {createServer} from 'node:net';
import {join, resolve} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {Queue} from 'bullmq';
import {Client, Connection} from '@temporalio/client';
import {createPoolServer} from '../lib/http.mjs';
import {redisOptions} from './bull.mjs';
import {externalId} from './pool.mjs';

const host = '127.0.0.1';
const secret = () => randomBytes(32).toString('hex');
const binary = name => process.env[name] && resolve(process.env[name]);
const redis = binary('REDIS_SERVER_BIN') || 'redis-server';
const temporal = binary('TEMPORAL_CLI_BIN') || 'temporal';
const root = resolve(import.meta.dirname, '../.local/tmp/connector55');
await mkdir(root, {recursive: true});
const dir = await mkdtemp(join(root, 'run-'));
const env = {PATH: process.env.PATH, HOME: dir, TMPDIR: dir, XDG_CACHE_HOME: dir,
  TEMPORAL_VERSION_CHECK_DISABLED: '1', NO_PROXY: host, no_proxy: host};
process.env.NO_PROXY = process.env.no_proxy = host;

const controller = new AbortController();
const {signal} = controller;
const stop = message => controller.abort(Error(message));
const deadline = setTimeout(() => stop('验收超时'), 75000);
for (const name of ['SIGINT','SIGTERM']) process.once(name, () => stop('已中断验收'));
const children = new Set();
let server, queue, connection;

async function freePort() {
  const listener = createServer().listen(0, host);
  await once(listener, 'listening');
  const {port} = listener.address();
  await new Promise(done => listener.close(done));
  return port;
}

async function until(probe) {
  for (;;) {
    signal.throwIfAborted();
    const value = await probe();
    if (value) return value;
    await sleep(100, undefined, {signal});
  }
}

function launch(name, command, args, settings = {}, input) {
  signal.throwIfAborted();
  const child = spawn(command, args, {cwd: dir, env: {...env, ...settings}});
  children.add(child);
  let log = '';
  child.stdout.on('data', chunk => { log = (log + chunk).slice(-8192); });
  child.stderr.on('data', chunk => { log = (log + chunk).slice(-8192); });
  child.on('error', error => stop(name + ' 启动失败，' + error.message));
  child.stdin.on('error', error => stop(name + ' 输入失败，' + error.message));
  child.stdin.end(input && JSON.stringify(input));
  const done = new Promise(resolve => child.once('close', code => {
    if (children.delete(child) && (!input || code !== 0)) stop(name + ' 意外退出\n' + log);
    resolve();
  }));
  return {done, output: () => log};
}

async function verify() {
  const rport = await freePort();
  const r = launch('Redis', redis, ['--bind', host, '--port', String(rport),
    '--save', '', '--appendonly', 'no', '--dir', dir, '--maxmemory-policy', 'noeviction']);
  await until(() => /Ready to accept connections/i.test(r.output()));
  const tport = await freePort();
  const t = launch('Temporal', temporal, ['server', 'start-dev', '--ip', host, '--port', String(tport),
    '--headless', '--disable-config-file', '--disable-config-env']);
  await until(() => t.output().includes('Temporal Server:'));
  console.log(r.output().match(/Redis version=[^,]+/)?.[0], t.output().match(/Temporal CLI .+/)?.[0]);

  const queues = {bull: {CONNECTOR_QUEUE: 'pilot-writer', REDIS_URL: 'redis://' + host + ':' + rport},
    temporal: {CONNECTOR_QUEUE: 'pilot-reviewer', TEMPORAL_ADDRESS: host + ':' + tport}};
  const inputs = {bull: {requestId: 'team-1', prompt: '验收任务 A'},
    temporal: {requestId: 'team-1', prompt: '验收任务 B'}};
  const ref = (id, data = inputs[id]) => externalId(data, queues[id].CONNECTOR_QUEUE);
  const worker = secret();
  const integrations = ['bull', 'temporal'].map((id, i) => ({
    id, agent: ['writer', 'reviewer'][i], token: secret(), nodes: ['test-mini']
  }));
  const app = createPoolServer({file: ':memory:', admin: secret(), workers: {'test-mini': worker},
    integrations, accountingEnv: {}, recoveryEnv: {}});
  server = app.server.listen(0, host);
  await once(server, 'listening');
  const origin = 'http://' + host + ':' + server.address().port;
  const script = id => join(import.meta.dirname, id + '.mjs');
  for (const {id, token} of integrations) {
    launch(id + ' worker', process.execPath, [script(id), 'worker'],
      {...queues[id], POOL_URL: origin, INTEGRATION_TOKEN: token});
  }
  async function submit(id, data = inputs[id]) {
    const child = launch(id + ' submit', process.execPath, [script(id), 'submit'], queues[id], data);
    await child.done;
    signal.throwIfAborted();
    assert.ok(child.output().includes(ref(id, data)));
  }
  await Promise.all(integrations.map(({id}) => submit(id)));
  await until(() => app.pool.state().jobs.length >= 2);

  async function post(action, body) {
    const response = await fetch(origin + '/api/worker/' + action, {
      method: 'POST', redirect: 'error', signal, headers: {
        authorization: 'Bearer ' + worker, 'content-type': 'application/json'
      }, body: JSON.stringify({id: 'test-mini', instance: 'fixture', ...body})
    });
    assert.equal(response.status, 200, action);
    return response.json();
  }
  const agents = integrations.map(item => item.agent);
  await post('heartbeat', {agents, tags: [], slots: 2, mock: false, cpu: 1, memory: 2, running: [],
    machine: {fingerprint: secret(), ready: true, gateway: true,
      agents: agents.map(id => ({id})), skills: [], checkedAt: Date.now()}});
  const expected = {};
  // Hold both leases simultaneously on one simulated Mac.
  for (let i = 0; i < 2; i++) {
    const {job} = await post('claim');
    assert.ok(job, '测试节点未取到任务');
    const source = integrations.find(item => item.agent === job.agent)?.id;
    assert.equal(job.prompt, inputs[source]?.prompt);
    expected[source] = job;
  }
  assert.equal(Object.keys(expected).length, 2);
  for (const {id, lease} of Object.values(expected)) {
    const response = await post('finish', {jobId: id, lease, ok: true, output: '仅存在于 ClawPool 的测试结果'});
    assert.equal(response.ok, true);
  }

  queue = new Queue(queues.bull.CONNECTOR_QUEUE, {connection: redisOptions(queues.bull)});
  connection = await Connection.connect({address: queues.temporal.TEMPORAL_ADDRESS});
  const client = new Client({connection});
  const handle = client.workflow.getHandle(ref('temporal'));
  const job = await until(async () => {
    const stored = await queue.getJob(ref('bull'));
    return stored?.finishedOn && stored;
  });
  assert.deepEqual(job.returnvalue, {id: expected.bull.id, status: 'succeeded'});
  assert.deepEqual(await handle.result(), {id: expected.temporal.id, status: 'succeeded'});
  const {taskQueue, runId} = await handle.describe();
  assert.equal(taskQueue, queues.temporal.CONNECTOR_QUEUE);
  await Promise.all(integrations.map(({id}) => submit(id)));
  assert.equal((await handle.describe()).runId, runId);
  assert.equal(await queue.getCompletedCount(), 1);
  const changed = {requestId: 'team-1', prompt: '同一请求号，冲突正文'};
  await Promise.all(integrations.map(({id}) => submit(id, changed)));
  const failure = await until(async () => {
    const stored = await queue.getJob(ref('bull', changed));
    return stored?.finishedOn && stored;
  });
  assert.equal(failure.failedReason, 'ClawPool HTTP 409');
  assert.equal(failure.attemptsMade, 1);
  const rejected = client.workflow.getHandle(ref('temporal', changed));
  await assert.rejects(rejected.result(), error =>
    error.cause?.cause?.message === 'ClawPool HTTP 409' && error.cause.cause.nonRetryable);
  assert.equal(app.pool.state().jobs.length, 2);
  console.log('通过 · 真实 Redis + BullMQ、Temporal Server + SDK、ClawPool HTTP，自定义队列、双智能体并发、重复投递与冲突拒绝');
  console.log('测试替身 · 一台 Mac 的设备信息、心跳与结果，未执行 OpenClaw 或模型调用');
}

try {
  await Promise.race([verify(), new Promise((_, reject) =>
    signal.addEventListener('abort', () => reject(signal.reason), {once: true}))]);
} finally {
  clearTimeout(deadline);
  controller.abort();
  await Promise.allSettled([queue?.close(), connection?.close()]);
  server?.close();
  server?.closeAllConnections();
  await Promise.all([...children].map(async child => {
    children.delete(child);
    const exited = once(child, 'close');
    child.kill();
    const timer = setTimeout(() => child.kill('SIGKILL'), 4000);
    await exited;
    clearTimeout(timer);
  }));
  await rm(dir, {recursive: true, force: true});
}
