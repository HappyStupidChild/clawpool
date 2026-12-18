import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { createPoolServer } from '../lib/http.mjs';
import { startWorker } from '../lib/worker.mjs';

test('two workers route jobs by tag, agent and node through pause and resume', async t => {
  const token = () => randomBytes(32).toString('base64url');
  const admin = token();
  const workers = { alpha: token(), beta: token() };
  const { server } = createPoolServer({ file: ':memory:', demo: true, admin, workers });
  const clients = [];
  t.after(async () => {
    try {
      await Promise.all(clients.map(client => client.stop()));
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port;

  async function request(path, body, bearer = admin, status = 200) {
    const response = await fetch(url + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: 'Bearer ' + bearer, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(3000),
    });
    const result = await response.json();
    assert.equal(response.status, status, path + ' ' + JSON.stringify(result));
    return result;
  }

  async function waitFor(label, predicate) {
    const deadline = Date.now() + 5000;
    do {
      const state = await request('state');
      if (predicate(state)) return state;
      await sleep(15);
    } while (Date.now() < deadline);
    assert.fail('Timed out waiting for ' + label);
  }

  // Demo mode bypasses admin login, but the per-worker credential still matters.
  await request('worker/claim', { id: 'alpha' }, workers.beta, 401);
  for (const [id, agents, tags] of [
    ['alpha', ['main', 'editor'], ['report']],
    ['beta', ['main'], ['web']],
  ]) {
    clients.push(startWorker({
      id, agents, tags, url, token: workers[id], slots: 2,
      mock: true, mockDelayMs: 80, intervalMs: 10,
    }));
  }
  await waitFor('registration', s => s.nodes.length === 2 && s.nodes.every(n => n.online));
  await request('nodes/alpha/pause', {});

  const submit = async body => (await request('jobs', body, admin, 201)).id;
  const [tagged, pinned, available] = await Promise.all([
    submit({ agent: 'main', tag: 'report', prompt: '汇总报告' }),
    submit({ agent: 'main', pin: 'alpha', prompt: '固定到指定节点' }),
    submit({ agent: 'main', prompt: '交给在线节点' }),
  ]);
  const paused = await waitFor('fallback routing', s =>
    s.jobs.some(j => j.id === available && j.status === 'succeeded'));
  assert.equal(paused.jobs.find(j => j.id === available).node, 'beta');
  for (const id of [tagged, pinned]) {
    assert.equal(paused.jobs.find(j => j.id === id).status, 'queued');
  }

  await request('nodes/alpha/resume', {});
  const [editor, web] = await Promise.all([
    submit({ agent: 'editor', prompt: '审核正文' }),
    submit({ agent: 'main', tag: 'web', prompt: '网页任务' }),
  ]);
  const expected = new Map([
    [tagged, 'alpha'], [pinned, 'alpha'], [available, 'beta'], [editor, 'alpha'], [web, 'beta'],
  ]);
  const done = await waitFor('all results', s =>
    s.jobs.length === expected.size && s.jobs.every(j => j.status === 'succeeded'));
  assert.ok(done.nodes.every(n => !n.paused && n.active === 0));
  for (const job of done.jobs) {
    assert.equal(job.node, expected.get(job.id));
    assert.equal(job.attempts, 1);
    const detail = await request('jobs/' + job.id);
    assert.ok(detail.output.includes(job.prompt));
    assert.ok(!Object.hasOwn(detail, 'lease'));
  }
});
