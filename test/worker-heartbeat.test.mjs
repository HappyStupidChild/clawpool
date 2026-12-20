import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { heartbeatDiagnostics, startWorker } from '../lib/worker.mjs';
import { releaseVersion } from '../lib/protocol.mjs';

function rejected(status, code, seconds) {
  const headers = new Headers();
  if (code !== undefined) headers.set('X-ClawPool-Heartbeat', code);
  if (seconds !== undefined) headers.set('Retry-After', seconds);
  return { status, headers };
}

test('heartbeat advice requires a recognized reason with its expected status', () => {
  function advice(status, code, seconds) {
    const lines = [];
    heartbeatDiagnostics(line => lines.push(line)).failed(rejected(status, code, seconds));
    assert.equal(lines.length, 1);
    return lines[0];
  }
  for (const [status, code, text] of [
    [409, 'instance_busy', /自动重试/],
    [409, 'fingerprint_changed', /指纹已变化/],
    [409, 'device_duplicate', /其他节点 ID/],
    [409, 'protocol_old', /升级 Worker/],
    [409, 'receipt_mismatch', /勿重复下发/],
    [400, 'agent_mismatch', /AGENTS/],
    [400, 'invalid_report', /心跳数据格式/],
    [403, 'mock_mismatch', /模拟与正式/],
  ]) {
    assert.match(advice(status, code), text);
    assert.doesNotMatch(advice(status === 409 ? 400 : 409, code), text);
  }
  assert.match(advice(401, 'instance_busy'), /认证未通过/);
  const legacy = advice(409);
  assert.match(legacy, /HTTP 409.*核对节点登记/);
  for (const unknown of ['__proto__', 'constructor', 'instance_busy, fingerprint_changed', 'private-id']) {
    assert.equal(advice(409, unknown), legacy);
  }
  for (let n = 1; n <= 21; n++) {
    assert.ok(advice(409, 'instance_busy', String(n)).includes('约 ' + n + ' 秒'));
  }
  const fallback = advice(409, 'instance_busy');
  assert.match(fallback, /最后一次心跳后的 20 秒/);
  for (const invalid of ['-1', '0', '01', '1.5', '22', '21, 1', 'private-value']) {
    assert.equal(advice(409, 'instance_busy', invalid), fallback);
  }
});

test('heartbeats suppress countdown noise, escalate persistent contention, and recover once per incident', () => {
  let now = 0;
  const lines = [];
  const diagnostic = heartbeatDiagnostics(line => lines.push(line), { clock: () => now });
  const busy = seconds => diagnostic.failed(rejected(409, 'instance_busy', String(seconds)));
  diagnostic.accepted();
  assert.deepEqual(lines, []);
  for (; now <= 20_000; now += 1000) busy(21 - now / 1000);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /约 21 秒/);
  now = 20_001;
  busy(19);
  assert.match(lines[1], /超过 20 秒.*后台服务/);
  now = 80_000;
  busy(15);
  assert.equal(lines.length, 2);
  now++;
  busy(5);
  assert.equal(lines[2], lines[1]);
  diagnostic.failed(rejected(409, 'receipt_mismatch'));
  assert.match(lines[3], /运维回执/);
  diagnostic.failed(rejected(409, 'receipt_mismatch'));
  busy(12);
  assert.match(lines[4], /约 12 秒/);
  diagnostic.accepted();
  diagnostic.accepted();
  assert.equal(lines.length, 6);
  assert.match(lines[5], /心跳已恢复.*核对.*投产检查.*接单条件/);
  now += 30_000;
  busy(14);
  assert.match(lines[6], /约 14 秒/);
  diagnostic.failed(new Error('private network details'));
  diagnostic.failed(new Error('private network details'));
  assert.match(lines[7], /连接或应答异常/);
  assert.equal(lines.length, 8);
  assert.doesNotMatch(lines.join(' '), /private/);
});

test('startup confirmation is opt-in and never duplicates an initial recovery message', () => {
  for (const delayed of [false, true]) {
    const startup = [], warnings = [];
    const diagnostic = heartbeatDiagnostics(line => warnings.push(line), {
      startupLog: line => startup.push(line),
    });
    if (delayed) diagnostic.failed(rejected(409, 'instance_busy'));
    assert.deepEqual(startup, []);
    diagnostic.accepted();
    diagnostic.accepted();
    const message = delayed ? '心跳已恢复' : '心跳已获控制端确认';
    assert.deepEqual(startup, [
      'Worker ' + releaseVersion + ' ' + message + '。请在「节点管理 → 接入诊断」核对版本和网关，再用「投产检查」确认接单条件。',
    ]);
    assert.equal(warnings.length, Number(delayed));
    diagnostic.failed(rejected(401));
    diagnostic.accepted();
    assert.equal(startup.length, 1);
    assert.equal(warnings.length, Number(delayed) + 2);
    assert.match(warnings.at(-1), /^心跳已恢复/);
  }
});

test('mock Worker keeps polling through rejections and only logs recovery after an accepted heartbeat', async t => {
  const lines = [], claims = [], instances = new Set();
  let pulses = 0;
  const token = 't'.repeat(48);
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    instances.add(JSON.parse(raw).instance);
    const reject = (status, reason, after) => {
      res.writeHead(status, { 'X-ClawPool-Heartbeat': reason, 'Retry-After': after });
      res.end('private response containing ' + token);
    };
    if (req.url === '/api/worker/claim') {
      claims.push(pulses);
      if (claims.length === 1) return reject(409, 'fingerprint_changed', '1');
      return res.end('{"job":null}');
    }
    pulses++;
    if (pulses < 4) return reject(409, 'instance_busy', String(22 - pulses));
    if (pulses === 4) return reject(409, 'private-id', 'private-header');
    if (pulses === 5) return res.end('{"ok":false}');
    return res.end('{"ok":true}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const worker = startWorker({
    url: 'http://127.0.0.1:' + server.address().port, token, id: 'mini', agents: ['writer'],
    mock: true, intervalMs: 20, heartbeatMs: 30, log: line => lines.push(line),
    startupLog(line) {
      lines.push(line);
      throw Error('fixture logging sink unavailable');
    },
  });
  t.after(async () => {
    await worker.stop();
    server.close();
    server.closeAllConnections();
  });
  const deadline = Date.now() + 8_000;
  while (pulses < 8 || claims.length < 2) {
    assert.ok(Date.now() < deadline, 'Worker did not resume polling');
    await sleep(20);
  }
  assert.equal(instances.size, 1);
  assert.ok(claims.every(at => at >= 6));
  assert.equal(lines.length, 5);
  assert.match(lines[0], /^\[mini\] 心跳失败（HTTP 409）.*约 21 秒/);
  assert.match(lines[1], /HTTP 409.*核对节点登记/);
  assert.match(lines[2], /心跳失败.*应答异常/);
  assert.ok(lines[3].startsWith('[mini] Worker ' + releaseVersion + ' 心跳已恢复。'));
  assert.match(lines[3], /节点管理 → 接入诊断/);
  assert.equal(lines[4], '[mini] 领取任务失败（HTTP 409）');
  for (const text of ['private', token, ...instances]) assert.ok(!lines.join(' ').includes(text));
});
