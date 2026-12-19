import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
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
  const end = Date.now() + 5000;
  while (!condition()) {
    assert.ok(Date.now() < end, 'worker did not reach the expected state');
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
