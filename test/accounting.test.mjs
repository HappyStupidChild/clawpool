import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { Pool } from '../lib/pool.mjs';
import { Accounting } from '../lib/accounting.mjs';
import { executeOpenClaw } from '../lib/worker.mjs';

const options = {
  AGENT_DEPARTMENTS: JSON.stringify({ main: '运营部' }),
  MODEL_RATES: JSON.stringify({
    'example/assistant': { input: 2, output: 8, cacheRead: 0.5, cacheWrite: 4 },
    'example/basic': { input: 1, output: 2 },
  }),
};
const details = { provider: 'example', model: 'assistant', input: 120, output: 30, cacheRead: 10, cacheWrite: 5, total: 165 };

function setup(t) {
  const pool = new Pool({});
  t.after(() => pool.close());
  const account = new Accounting(pool, options);
  pool.heartbeat({ id: 'mac', agents: ['main', 'editor'], tags: [], cpu: 10, memory: 50, mock: false, running: [], slots: 1 });
  function finish(usage, ok = true) {
    const { job } = pool.claim('mac');
    const body = { id: 'mac', jobId: job.id, lease: job.lease, output: 'test', ok, usage };
    pool.transaction(() => {
      pool.finish(body);
      account.record(body);
    });
    return body;
  }
  return { pool, account, finish };
}

test('accepted attempts include failed retries, with cache-aware prices and no duplicate charge', t => {
  const { pool, account, finish } = setup(t);
  pool.create({ agent: 'main', prompt: 'test', maxAttempts: 2 });
  finish(details, false);
  const body = finish({ provider: 'example', model: 'basic', input: 100, output: 10 });
  account.record(body);
  const [report] = account.report();
  assert.equal(report.succeeded, 1);
  assert.equal(report.failed, 1);
  assert.equal(report.tokens, 275);
  assert.equal(report.department, '运营部');
  assert.ok(Math.abs(report.costUsd - (240 + 240 + 5 + 20 + 100 + 20) / 1_000_000) < 1e-12);
  // Operators can revise a rate mapping without modifying historical raw counts.
  assert.equal(new Accounting(pool, {}).report()[0].costUsd, null);
});

test('missing rates, totals without itemized usage and absent model names retain known tokens only', t => {
  const { pool, account, finish } = setup(t);
  pool.create({ agent: 'main', prompt: 'test' });
  finish({ ...details, model: 'basic' }); // No cache pricing.
  pool.create({ agent: 'main', prompt: 'test' });
  finish({ ...details, total: 170 });
  pool.create({ agent: 'editor', prompt: 'test' });
  finish({ total: 15 });
  assert.deepEqual(account.report(), [
    { agent: 'editor', department: '未分组', succeeded: 1, failed: 0, tokens: 15, costUsd: null },
    { agent: 'main', department: '运营部', succeeded: 2, failed: 0, tokens: 335, costUsd: null },
  ]);
});

test('unavailable or malformed usage never blocks completion or becomes a fictitious zero', t => {
  const { pool, account, finish } = setup(t);
  const samples = [details, null, undefined, 'error', [], { input: '100' }, { ...details, total: -5 },
    { ...details, model: {}, input: 0.5 }, { ...details, cacheRead: Number.MAX_SAFE_INTEGER + 1 }];
  for (const sample of samples) {
    const { id } = pool.create({ agent: 'main', prompt: 'test' });
    finish(sample);
    assert.equal(pool.get(id).status, 'succeeded');
  }
  assert.deepEqual(account.report(), [
    { agent: 'main', department: '运营部', succeeded: samples.length, failed: 0, tokens: null, costUsd: null },
  ]);
  assert.throws(() => new Accounting(pool, { MODEL_RATES: '{"provider/model":{"input":-1}}' }), /MODEL_RATES/);
  assert.throws(() => new Accounting(pool, { AGENT_DEPARTMENTS: '[]' }), /AGENT_DEPARTMENTS/);
});

test('worker keeps OpenClaw token fields only, including valid usage from a failed turn', async t => {
  mkdirSync('.local/tmp', { recursive: true });
  const dir = mkdtempSync('.local/tmp/meters-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = dir + '/fixture.cjs';
  const { provider, model, ...usage } = details;
  const envelope = {
    status: 'ok',
    result: { payloads: [{ text: 'answer' }], meta: { agentMeta: {
      provider, model, sessionId: 'private', usage: { ...usage, cost: { total: 1234 }, privateField: 'private' },
    } } },
  };
  writeFileSync(path, `#!/usr/bin/env node
require('node:fs').readFileSync(0);
console.log(${JSON.stringify(JSON.stringify(envelope))});
if (process.argv.includes('fail')) process.exitCode = 1;`, { mode: 0o700 });
  const readings = [];
  const run = agent => executeOpenClaw({ agent, id: 'job-1', prompt: 'test', timeoutSec: 30 },
    new AbortController().signal, path, value => readings.push(value));
  assert.equal(await run('main'), 'answer');
  await assert.rejects(run('fail'), /退出码/);
  assert.deepEqual(readings, [details, details]);
});
