import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { executeOpenClaw, startWorker } from '../lib/worker.mjs';

const token = 'a'.repeat(48);
const config = {
  url: 'http://127.0.0.1', id: 'mini-01', token, agents: ['ops', 'research'],
  tags: ['mac'], slots: 2, mock: true, mockDelayMs: 30, intervalMs: 10, log() {},
};
const task = {
  id: 'example-001', lease: 'sample', agent: 'ops', timeoutSec: 30,
  prompt: '--deliver $(echo 123)\n请总结「测试」',
};

async function cli(t, script) {
  await mkdir('.local/tmp', { recursive: true });
  const dir = await mkdtemp('.local/tmp/clawpool-test-');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'openclaw.cjs');
  await writeFile(path, '#!/usr/bin/env node\n' + script, { mode: 0o700 });
  return path;
}

async function mockPool(t, handle, options = {}) {
  const server = createServer(async (req, res) => {
    assert.equal(req.method, 'POST');
    assert.equal(req.headers.authorization, 'Bearer ' + token);
    req.setEncoding('utf8');
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    assert.equal(body.id, config.id);
    const [code, reply] = handle(req.url.slice('/api/worker/'.length), body);
    res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(reply));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const worker = startWorker({ ...config, ...options, url: 'http://127.0.0.1:' + server.address().port });
  t.after(async () => {
    await worker.stop();
    await new Promise(resolve => server.close(resolve));
  });
  return worker;
}

async function until(condition) {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > deadline) assert.fail('Timed out waiting for worker');
    await sleep(10);
  }
}

test('worker rejects insecure endpoints, ambiguous identity and excessive concurrency', () => {
  for (const invalid of [
    { url: 'http://example.org' }, { url: 'https://user:password@example.org' },
    { token: 'missing' }, { id: 'bad id' }, { agents: [] }, { agents: ['--bad'] },
    { agents: Array.from({length:257},(_,i)=>'member'+i) },
    { tags: Array.from({length:257},(_,i)=>'tag'+i) },
    { slots: 0 }, { slots: 65 }, { slots: 2.5 },
  ]) assert.throws(() => startWorker({ ...config, ...invalid }));
});

test('OpenClaw receives a dedicated session, stdin and a restricted environment', async t => {
  const saved = process.env.WORKER_TOKEN;
  process.env.WORKER_TOKEN = token;
  t.after(() => {
    if (saved === undefined) delete process.env.WORKER_TOKEN;
    else process.env.WORKER_TOKEN = saved;
  });
  const command = await cli(t, `
    const input = require('node:fs').readFileSync(0, 'utf8');
    const text = JSON.stringify({input, args: process.argv.slice(2), secret: process.env.WORKER_TOKEN});
    console.log(JSON.stringify({status: 'ok', result: {payloads: [{ text }]}}));`);
  const result = JSON.parse(await executeOpenClaw(task, new AbortController().signal, command));
  assert.deepEqual(result, {
    input: task.prompt,
    args: ['agent', '--agent', 'ops', '--session-key', 'agent:ops:clawpool:example-001',
      '--timeout', '30', '--json', '--message-file', '-'],
  });
});

test('OpenClaw non-success and invalid responses fail closed without raw stderr', async t => {
  const signal = new AbortController().signal;
  const failed = await cli(t, `
    console.error('secret');
    console.log(JSON.stringify({status:'ok',result:{payloads:[{text:'secret',isError:true}]}}));`);
  await assert.rejects(executeOpenClaw(task, signal, failed), /^Error: OpenClaw 未正常完成，请检查本机 Gateway 运行记录$/);
  const invalid = await cli(t, 'console.log("not JSON")');
  await assert.rejects(executeOpenClaw(task, signal, invalid), /JSON/);
  await assert.rejects(executeOpenClaw(task, signal, invalid + '-missing'), /无法启动/);
});

test('local worker abort interrupts a hung CLI process', async t => {
  const command = await cli(t, 'setInterval(() => {}, 60000);');
  await assert.rejects(executeOpenClaw(task, AbortSignal.timeout(100), command), /停止/);
});

test('worker advertises resources, limits concurrent claims and drains active jobs', async t => {
  let hello;
  let claims = 0;
  const reported = [];
  const worker = await mockPool(t, (action, body) => {
    if (action === 'heartbeat') hello = body;
    if (action === 'claim') {
      assert.ok(hello);
      claims++;
      return [200, { job: { ...task, id: 'job-' + claims, prompt: '甲'.repeat(64_000) } }];
    }
    if (action === 'finish') reported.push(body);
    return [200, { ok: true }];
  }, { mockDelayMs: 200 });
  await until(() => claims >= 2);
  await sleep(50);
  await worker.stop();
  assert.equal(claims, 2);
  assert.equal(hello.slots, 2);
  assert.equal(hello.mock, true);
  assert.deepEqual(hello.agents, config.agents);
  assert.deepEqual(hello.tags, config.tags);
  for (const value of [hello.cpu, hello.memory]) assert.ok(Number.isInteger(value) && value >= 0 && value <= 100);
  assert.equal(reported.length, 2);
  assert.ok(reported.every(r => r.ok && r.output.length === 64_000));
});

test('report retry preserves lease and disallowed agents are rejected locally', async t => {
  const jobs = [task, { ...task, id: 'example-002', agent: 'admin' }];
  const reported = [];
  await mockPool(t, (action, body) => {
    if (action === 'claim') return [200, { job: jobs.shift() ?? null }];
    if (action === 'finish') {
      reported.push(body);
      if (reported.length === 1) return [503, { error: 'temporary' }];
      if (reported.length === 3) return [409, { error: 'stale' }];
    }
    return [200, { ok: true }];
  }, { slots: 1 });
  await until(() => reported.length >= 3);
  assert.equal(reported.length, 3);
  assert.deepEqual(reported[0], reported[1]);
  assert.equal(reported[1].lease, task.lease);
  assert.equal(reported[1].ok, true);
  assert.equal(reported[2].ok, false);
  assert.match(reported[2].output, /允许列表/);
});

test('OpenClaw warns on omitted media and invalid characters without returning file locations',async t=>{
  const run=async payloads=>{
    const command=await cli(t,'console.log('+JSON.stringify(JSON.stringify({result:{payloads}}))+')');
    return executeOpenClaw(task,new AbortController().signal,command);
  };
  const mediaUrl='file:///example/local-only.png';
  assert.equal(await run([{text:'正文',mediaUrl}]),'正文\n[仅返回文本，附件未传输]');
  assert.equal(await run([{text:'正文'},{mediaUrls:[mediaUrl]}]),'正文\n[仅返回文本，附件未传输]');
  assert.equal(await run([{text:'第一段',mediaUrls:[]},{text:'第二段'}]),'第一段\n第二段');
  assert.equal(await run([{text:'甲\0乙'}]),'甲�乙\n[文本含无效字符，已替换]');
  await assert.rejects(run([{mediaUrl}]),/未返回文本结果/);
});

test('a native chat overrides only the current model, scopes session key and reports tool names without inputs',async t=>{
  const command=await cli(t,`
    require('node:fs').readFileSync(0,'utf8');
    const text=JSON.stringify(process.argv.slice(2));
    console.log(JSON.stringify({status:'ok',result:{payloads:[{text}],meta:{toolSummary:{calls:2,tools:['read','web_search','invalid/path']}}}}));`);
  const item={...task,chat:{session:'a'.repeat(40),model:'provider/chat'}};
  const result=JSON.parse(await executeOpenClaw(item,new AbortController().signal,command));
  assert.equal(result[result.indexOf('--session-key')+1],'agent:ops:clawpool:chat-'+'a'.repeat(40));
  assert.equal(result[result.indexOf('--model')+1],'provider/chat');
  assert.deepEqual(item.tools,['read','web_search']);
});
