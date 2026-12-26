import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Pool } from '../lib/pool.mjs';
import { deliverResult, executeAttempt, executeOpenClaw, startWorker } from '../lib/worker.mjs';

const job = { id:'delivery-1', lease:'lease-1', agent:'main', prompt:'test', timeoutSec:30 };

async function fixture(t) {
  const root = join(import.meta.dirname, '../.local/tmp');
  await mkdir(root, { recursive:true });
  const dir = await mkdtemp(join(root, 'worker-delivery-'));
  t.after(() => rm(dir, { recursive:true, force:true }));
  const path = join(dir, 'fixture.cjs');
  await writeFile(path, `#!/usr/bin/env node
const mode = require('node:fs').readFileSync(0, 'utf8');
const result = { payloads:[{text:'answer'}], meta:{agentMeta:{usage:{total:12}}} };
if (mode.startsWith('{')) {
  const answer = JSON.parse(mode);
  Object.assign(result.meta, answer.meta);
  if (answer.payloads) result.payloads = answer.payloads;
}
if (mode === 'failed') result.payloads = [{text:'private', isError:true}];
if (mode === 'empty') result.payloads = [];
if (mode === 'timeoutPayload') result.payloads = [{isError:true,text:'private 运行超时'}];
if (mode === 'progress') result.status = 'running';
if (mode === 'aborted') result.meta.aborted = true;
if (mode === 'timeout') result.error = {code:'ETIMEDOUT'};
if (mode === 'deadline') result.error = 'Gateway deadline exceeded';
if (mode === 'exit') process.exitCode = 2;
if (mode === 'invalid') console.log('invalid private output');
else if (mode === 'encoding') process.stdout.write(Buffer.from('{"payloads":[{"text":"\\xff"}]}','latin1'));
else if (mode === 'hang') setInterval(() => {}, 60000);
else if (mode === 'excess') process.stdout.write('x'.repeat(4 * 1024 * 1024 + 1));
else console.log(JSON.stringify({status:'ok',result}));`, { mode:0o700 });
  return (prompt, options = {}) => {
    const task = { ...job, prompt, timeoutSec:options.timeoutSec ?? job.timeoutSec };
    const signal = options.signal ?? new AbortController().signal;
    return executeAttempt(task, signal, usage =>
      executeOpenClaw(task, signal, options.missing ? path + '-missing' : path, usage));
  };
}

function unknown(body) {
  assert.equal(body.uncertain, true);
  assert.equal(Object.hasOwn(body,'ok'), false);
  assert.equal(body.jobId, job.id);
  assert.equal(body.lease, job.lease);
  assert.doesNotMatch(body.output, /private/);
}

test('only positive evidence of a failed turn or a launch failure yields ok:false', async t => {
  const run = await fixture(t);
  const success = await run('ok');
  assert.equal(success.ok, true);
  assert.equal(success.output, 'answer');
  assert.equal(success.usage.total, 12);
  for (const failure of [await run('failed'), await run('launch', { missing:true })]) {
    assert.equal(failure.ok, false);
    assert.equal(Object.hasOwn(failure,'uncertain'), false);
    assert.doesNotMatch(failure.output, /private/);
  }
  for (const mode of ['invalid','encoding','empty','excess','exit','aborted','timeout','deadline','timeoutPayload','progress']) {
    const body = await run(mode);
    unknown(body);
    if (!['invalid','encoding','excess'].includes(mode)) assert.equal(body.usage.total, 12);
  }
  const hung = await run('hang', { timeoutSec:1 });
  unknown(hung);
  assert.match(hung.output,/超时/);
  unknown(await run('hang', { signal:AbortSignal.timeout(100) }));
});

test('only final text is delivered, including when normal tool use affected external state', async t => {
  const run = await fixture(t);
  const interim = [{text:'private trace',isReasoning:true},{text:'private progress',isCommentary:true}];
  unknown(await run(JSON.stringify({payloads:interim})));
  for (const meta of [
    {stopReason:'stop',livenessState:'working',hadPotentialSideEffects:true,replayInvalid:true},
    {completion:{finishReason:'end_turn',refusal:false},pendingToolCalls:[]},
    {stopReason:'toolUse',intentionalTerminalCompletion:'tool-batch'},
  ]) {
    const answer = await run(JSON.stringify({meta,payloads:[...interim,{text:'one'},{text:'two'}]}));
    assert.equal(answer.ok, true);
    assert.equal(answer.output, 'one\ntwo');
    assert.equal(answer.usage.total, 12);
  }
});

test('incomplete turns and failed turns with possible effects do not advance or replay a normal job', async t => {
  const run = await fixture(t);
  const pool = new Pool({demo:true});
  t.after(() => pool.close());
  for (const meta of [
    {stopReason:'length'}, {completion:{finishReason:'max_tokens'}}, {completion:{refusal:true}},
    {timeoutPhase:'provider'}, {stopReason:'tool_calls'}, {pendingToolCalls:[{name:'private'}]},
    {yielded:true}, {continuationPending:true}, {livenessState:'paused'},
    {error:{kind:'incomplete_turn',message:'private'}},
    {error:{message:'private'},hadPotentialSideEffects:true}, {error:{message:'private'},replayInvalid:true},
  ]) {
    const prompt = JSON.stringify({meta,payloads:[{text:'private unfinished',isError:!!meta.error}]});
    const body = await run(prompt);
    unknown(body);
    assert.equal(body.usage.total, 12);
    pool.heartbeat({id:'mini',agents:['main'],tags:[],slots:1,mock:true,cpu:1,memory:1,running:[]});
    const {id} = pool.create({agent:'main',prompt,maxAttempts:3});
    const {job:claim} = pool.claim('mini');
    assert.equal(claim.id,id);
    pool.finish({...body,id:'mini',jobId:id,lease:claim.lease});
    assert.equal(pool.get(id).status, 'review');
    assert.equal(pool.claim('mini').job,null);
  }
});

test('explicit terminal failures are not reported as successful text even with an outer ok status', async t => {
  const run = await fixture(t);
  for (const meta of [
    {stopReason:'error'}, {completion:{stopReason:'error'}},
    {terminalToolFailure:{code:'UNKNOWN_TOOL_ID'}}, {failureSignal:{kind:'execution_denied'}},
    {agentTerminal:{agentSuccess:'false'}},
  ]) {
    const body = await run(JSON.stringify({meta,payloads:[{text:'private'}]}));
    assert.equal(body.ok,false);
    assert.equal(body.usage.total,12);
    assert.doesNotMatch(body.output,/private/);
  }
});

test('a connection restored after 30 seconds recovers the exact result without invoking the agent again', async () => {
  const { signal } = new AbortController();
  let starts = 0, now = 0;
  const body = await executeAttempt(job, signal, usage => {
    starts++;
    usage({total:5});
    return 'result';
  });
  const sends = [];
  const confirmed = await deliverResult(body, {
    signal, clock:() => now, wait:async ms => { now += ms; }, warn() {},
    send:async value => {
      sends.push(structuredClone(value));
      if (now < 30_000) throw Error('offline');
    },
  });
  assert.equal(confirmed, true);
  assert.equal(starts, 1);
  assert.ok(sends.length > 6 && now >= 30_000 && now < 45_000);
  for (const value of sends) assert.deepEqual(value, body);
});

test('delivery is bounded, stops on permanent errors and drains promptly during backoff', async () => {
  const report = { jobId:job.id, lease:job.lease, uncertain:true, output:'unknown' };
  async function simulate(status, stop = false) {
    let now = 0, sends = 0;
    const controller = new AbortController();
    const confirmed = await deliverResult(report, {
      signal:controller.signal, clock:() => now, warn() {},
      wait:async (ms, _, {signal}) => {
        if (stop) controller.abort();
        signal.throwIfAborted();
        now += ms;
      },
      send:async () => { sends++; throw Object.assign(Error('lost'), {status}); },
    });
    assert.equal(confirmed, false);
    assert.ok(now < 45_000 && sends <= 16);
    return sends;
  }
  for (const code of [400,401,403,409,413]) assert.equal(await simulate(code), 1);
  for (const code of [408,429,503]) assert.ok(await simulate(code) > 6);
  assert.equal(await simulate(503, true), 2);
});

// Intercept fetch in this test process only. No host listener or real service is required.
function simulateWorker(t, handler, options = {}) {
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const data = await handler(url.split('/').at(-1), JSON.parse(init.body));
    if (typeof data === 'number') return { ok:false, status:data };
    return { ok:true, json:async () => data ?? {ok:true} };
  });
  const worker = startWorker({ url:'http://127.0.0.1', token:'a'.repeat(48), id:'test-node',
    agents:['main'], slots:2, mock:true, mockDelayMs:5, intervalMs:10, heartbeatMs:20,
    log() {}, ...options });
  t.after(() => worker.stop());
}

async function until(condition) {
  const end = performance.now() + 5000;
  while (!condition()) {
    assert.ok(performance.now() < end, 'worker did not reach the expected state');
    await sleep(10);
  }
}

test('heartbeat invalidation matches both the active job and lease, including with an older finish endpoint', async t => {
  const queue = [job, { ...job, id:'other', lease:'lease-2' }];
  const reports = [];
  let notified = false;
  simulateWorker(t, (action, body) => {
    if (action === 'claim') return { job:queue.shift() ?? null };
    if (action === 'heartbeat' && body.running.length === 2 && !notified) {
      notified = true;
      return { ok:true, invalidated:[{id:'other',lease:job.lease}, {id:job.id,lease:job.lease}] };
    }
    if (action === 'finish') {
      reports.push(body);
      if (body.uncertain) return 400;
    }
  }, {mockDelayMs:650});
  await until(() => reports.length >= 2);
  assert.equal(notified, true);
  const first = reports.find(r => r.jobId === job.id);
  unknown(first);
  assert.match(first.output, /租约/);
  assert.equal(reports.find(r => r.jobId === 'other').ok, true);
  assert.equal(reports.length, 2);
});

test('claims exclude executing and uploading IDs, stale claims never repeat an invocation, lost replies do not change the outcome', async t => {
  let issued = false, duplicate = false, invalidated = false;
  const reports = [], exclusions = [];
  simulateWorker(t, (action, body) => {
    if (action === 'claim') {
      if (!issued) { issued = true; return { job }; }
      exclusions.push({ pending:reports.length, exclude:body.exclude });
      if (reports.length === 1 && !duplicate) {
        duplicate = true;
        return { job:{ ...job, lease:'legacy-second' } };
      }
      return { job:null };
    }
    if (action === 'heartbeat' && reports.length === 1 && body.running.length) {
      invalidated = true;
      return { ok:true, invalidated:body.running };
    }
    if (action === 'finish') {
      reports.push(body);
      if (reports.length === 1) throw Error('disconnected after commit');
    }
  });
  await until(() => reports.length >= 2 && exclusions.some(x => x.pending === 2));
  assert.ok(duplicate && invalidated);
  for (const pending of [0,1,2]) {
    const claim = exclusions.find(x => x.pending === pending);
    assert.deepEqual(claim.exclude, pending === 2 ? [] : [job.id]);
  }
  assert.equal(reports.length, 2);
  assert.equal(reports[0].ok, true);
  assert.deepEqual(reports[1], reports[0]);
});

test('a stale heartbeat response cannot open polling after a simulated sleep', async t => {
  let now = Date.now(), beats = 0;
  t.mock.method(Date, 'now', () => now);
  const claims = [], receipts = [];
  simulateWorker(t, (action, body) => {
    if (action === 'heartbeat') {
      if (++beats === 1) {
        now += 20_001;
        return {ok:true, command:{id:'old-probe',kind:'probe',args:{}}};
      }
      if (body.receipt) receipts.push(body.receipt);
      return {ok:true, ack:body.receipt?.id};
    }
    if (action === 'claim') {
      claims.push(beats);
      return { job:null };
    }
  });
  await until(() => claims.length);
  assert.ok(claims.every(n => n >= 2));
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].id, 'old-probe');
  assert.equal(receipts[0].ok, false);
  assert.match(receipts[0].message, /心跳.*未执行/);
});

test('a delayed claim cannot launch a task already in review, even after a newer heartbeat', async t => {
  let now = Date.now(), beats = 0;
  t.mock.method(Date, 'now', () => now);
  const pool = new Pool({clock:() => now, demo:true});
  const first = pool.create({agent:'writer', prompt:'第一条'});
  const next = pool.create({agent:'main', prompt:'第二条'});
  const launches = [], reports = [];
  const renewed = Promise.withResolvers();
  simulateWorker(t, async (action, body) => {
    if (action === 'heartbeat') {
      // A later heartbeat does not carry the lease of the unresolved claim.
      const reply = pool.heartbeat(body);
      if (++beats >= 3) renewed.resolve();
      return reply;
    }
    if (action === 'claim') {
      const reply = pool.claim(body.id, body.exclude);
      if (reply.job?.id === first.id) {
        now += 45_000;
        pool.expire();
        await renewed.promise;
      }
      return reply;
    }
    if (action === 'finish') {
      reports.push(body);
      if (body.jobId === first.id) return 409;
      return pool.finish(body);
    }
  }, {agents:['writer','main'], mockFailure:id => { launches.push(id); }});
  t.after(() => pool.close());
  try { await until(() => reports.length >= 2); }
  finally { renewed.resolve(); }
  assert.deepEqual(launches, [next.id]);
  const old = reports.find(r => r.jobId === first.id);
  assert.equal(old.ok, false);
  assert.match(old.output, /领取.*未执行/);
  assert.equal(pool.get(first.id).status, 'review');
  assert.equal(pool.get(next.id).status, 'succeeded');
});

test('a second agent does not start across a blocked upload, then polling resumes after recovery', async t => {
  const root = join(import.meta.dirname, '../.local/tmp');
  await mkdir(root, { recursive:true });
  const dir = await mkdtemp(join(root, 'worker-pending-'));
  const blocked = Promise.withResolvers(), reported = Promise.withResolvers();
  const launches = [], reports = [];
  let claims = 0, previous = 0;
  simulateWorker(t, async (action, body) => {
    if (action === 'heartbeat') {
      if (body.delivery.blocked) {
        blocked.resolve();
        await reported.promise;
      }
      return {ok:true, deliveryProtocol:1};
    }
    if (action === 'claim') {
      const n = ++claims;
      if (n === 2) await blocked.promise;
      return {job:n <= 3 ? {...job, id:'job'+n, lease:'lease'+n, agent:n === 2 ? 'writer' : 'main'} : null};
    }
    if (action === 'finish') {
      reports.push(body);
      if (body.jobId === 'job1' && !previous++) return 409;
      if (body.jobId === 'job2') reported.resolve();
    }
  }, {agents:['writer','main'], outboxDirectory:dir, mockFailure:id => { launches.push(id); }});
  t.after(() => rm(dir, { recursive:true, force:true }));
  try { await until(() => reports.some(r => r.jobId === 'job3')); }
  finally { blocked.resolve(); reported.resolve(); }
  assert.deepEqual(launches, ['job1','job3']);
  assert.deepEqual(reports.map(r => [r.jobId,r.ok]), [['job1',true],['job2',false],['job1',true],['job3',true]]);
  assert.match(reports[1].output, /回传.*未执行/);
  assert.deepEqual(reports[0],reports[2]);
});

// The startup notice runs just after manage() has begun waiting on discovery.
// Pause before its continuation or one microtask later during command discovery.
for (const phase of ['worker refresh','command refresh','online boundary']) {
  test('a buffered operation checks the heartbeat before applying changes at ' + phase, async t => {
    let now = Date.now(), issued = false;
    t.mock.method(Date, 'now', () => now);
    const valid = phase === 'online boundary';
    const pause = () => { now += valid ? 20_000 : 20_001; };
    const responses = [];
    simulateWorker(t, (action, body) => {
      if (action === 'claim') return {job:null};
      if (action !== 'heartbeat') return;
      if (!issued) {
        issued = true;
        return {ok:true, command:{id:'copy',kind:'backup',args:{}}};
      }
      if (body.receipt) responses.push(body);
      return {ok:true,ack:body.receipt?.id};
    }, {startupLog:() => phase === 'worker refresh' ? pause() : queueMicrotask(pause)});
    await until(() => responses.length);
    const {receipt,machine} = responses[0];
    assert.equal(receipt.id, 'copy');
    assert.equal(receipt.ok, valid);
    if (!valid) assert.match(receipt.message, /心跳.*未执行/);
    assert.equal(machine.backups.length, valid ? 1 : 0);
  });
}
