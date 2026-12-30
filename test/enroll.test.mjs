import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createHash, randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { parseEnv } from 'node:util';
import { createPoolServer } from '../lib/http.mjs';
import { locationStore } from '../lib/worker-network.mjs';

function workspace(t) {
  mkdirSync('.local/tmp', { recursive: true });
  const parent = resolve(mkdtempSync('.local/tmp/enroll-')),root=parent+'/ops';
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  mkdirSync(root);
  mkdirSync(parent+'/lib');
  copyFileSync('lib/worker-network.mjs',parent+'/lib/worker-network.mjs');
  copyFileSync('ops/enroll.mjs', root + '/enroll.mjs');
  function enroll(url, id, code, ...opts) {
    return new Promise(resolve => {
      const args = ['enroll.mjs', '--url', url, '--id', id, ...opts];
      const child = execFile(process.execPath, args, {
        cwd: root, env: { HOME: root, TMPDIR: root }, timeout: 8000,
      }, (err, out, stderr) => resolve({ status: err ? err.code : 0, log: out + stderr }));
      child.stdin.on('error', () => {}); // An invalid CLI option may close stdin before reading.
      child.stdin.end(code + '\n');
    });
  }
  return { root, enroll };
}

async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return 'http://127.0.0.1:' + server.address().port;
}

test('batch invites become per-device credentials through the stdin enrollment CLI', async t => {
  const admin = randomBytes(32).toString('base64url');
  const { server } = createPoolServer({ admin, workers: {}, file: ':memory:' });
  const url = await listen(t, server);
  const { root, enroll } = workspace(t);
  const ids = ['mini-01', 'mini-02'];
  const res = await fetch(url + '/api/invitations', {
    method: 'POST', headers: { authorization: 'Bearer ' + admin, 'content-type': 'application/json' },
    body: JSON.stringify({ ids }),
  });
  assert.equal(res.status, 201);
  const { invitations } = await res.json();
  assert.equal(invitations.length, 2);
  for (const { id, code } of invitations) {
    const manual=id===ids[1];
    const result = await enroll(url, id, code, '--agents', 'main,research', '--tags', 'web', '--slots', '3',...(manual?['--address-hours','0']:[]));
    assert.equal(result.status, 0, result.log);
    const path = root + '/' + id + '.env';
    assert.equal(statSync(path).mode & 0o777, 0o600);
    const { WORKER_TOKEN: token, ...settings } = parseEnv(readFileSync(path, 'utf8'));
    assert.equal(locationStore(root,id,url,token).nativeState().addressHours,manual?0:1);
    if(!manual)assert.match(result.log,/Apple 地图.*--address-hours 0/);
    assert.deepEqual(settings, { POOL_URL: url, WORKER_ID: id, AGENTS: 'main,research', TAGS: 'web', SLOTS: '3' });
    assert.ok(!result.log.includes(code) && !result.log.includes(token));
    const heartbeat = await fetch(url + '/api/worker/heartbeat', {
      method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ id, agents: ['main', 'research'], tags: ['web'], slots: 3,
        mock: false, cpu: 12, memory: 45, running: [] }),
    });
    assert.equal(heartbeat.status, 200);
    await heartbeat.json();
    const duplicate = await enroll(url, id, code);
    assert.equal(duplicate.status, 1);
    assert.match(duplicate.log, /未提交/);
    assert.ok(parseEnv(readFileSync(path, 'utf8')).WORKER_TOKEN === token);
    const other = workspace(t);
    const replay = await other.enroll(url, id, code);
    assert.equal(replay.status, 1);
    assert.match(replay.log, /401/);
    assert.ok(!existsSync(other.root + '/' + id + '.env'));
  }
});

test('invalid options, redirects and malformed tokens cannot create credential files', async t => {
  const { root, enroll } = workspace(t);
  const code = randomBytes(24).toString('base64url');
  let calls = 0;
  const url = await listen(t, createServer((req, res) => {
    req.resume();
    calls++;
    if (calls === 1) res.writeHead(307, { Location: '/replay' }).end(code);
    else res.end(JSON.stringify({ token: code + '\nWORKER_ID=override' }));
  }));
  for (const args of [
    ['http://example.invalid', 'mini', code], [url, '../mini', code], [url, 'server', code],
    [url, 'mini', code, '--tags', 'web\nSLOTS=1'], [url, 'mini', code, '--slots', '65'],
    [url,'mini',code,'--address-hours','2'],[url,'mini',code,'--address-hours','01'],[url, 'mini', 'short'], [url, 'mini', code, '--ca', 'bad.pem'],
  ]) {
    const result = await enroll(...args);
    assert.equal(result.status, 1);
    assert.ok(!result.log.includes(code));
  }
  assert.equal(calls, 0);
  for (const expected of [1, 2]) {
    const result = await enroll(url, 'mini', code);
    assert.equal(result.status, 1);
    assert.ok(!result.log.includes(code));
    assert.ok(!existsSync(root + '/mini.env'));
    assert.equal(calls, expected);
  }
});

async function post(url, action, body, status, token) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = 'Bearer ' + token;
  const res = await fetch(url + '/api/' + action, { method: 'POST', headers, body: JSON.stringify(body) });
  assert.equal(res.status, status, action);
  return res.json();
}

test('demo cannot issue or redeem real device credentials', async t => {
  const admin = randomBytes(32).toString('base64url');
  const { server } = createPoolServer({ admin, workers: {}, demo: true });
  const url = await listen(t, server);
  await post(url, 'invitations', { ids: ['mini'] }, 403, admin);
  await post(url, 'enroll', { id: 'mini', code: 'a'.repeat(32) }, 403);
});

test('admin-only invitations expire, rotate and persist only digests, with immediate revocation', async t => {
  const admin = randomBytes(32).toString('base64url');
  const id = 'mini-01';
  let now = Date.now();
  const { server, pool } = createPoolServer({ admin, workers: {}, clock: () => now });
  const url = await listen(t, server);
  const issue = async () => (await post(url, 'invitations', { ids: [id] }, 201, admin)).invitations[0];
  const stored = () => pool.sql('SELECT * FROM devices WHERE id=?').get(id);
  const digest = s => createHash('sha256').update(s).digest();
  await post(url, 'invitations', { ids: [id] }, 401);
  const first = await issue();
  assert.equal(first.expiresAt, now + 30 * 60_000);
  assert.ok(digest(first.code).equals(stored().invite));
  assert.equal(stored().secret, null);
  now = first.expiresAt;
  await post(url, 'enroll', { id, code: first.code }, 401);
  const stale = await issue();
  const { code } = await issue();
  await post(url, 'enroll', { id, code: stale.code }, 401);
  await post(url, 'enroll', { id: id.toUpperCase(), code }, 401);
  const { token } = await post(url, 'enroll', { id, code }, 200);
  assert.ok(digest(token).equals(stored().secret));
  assert.equal(stored().invite, null);
  await post(url, 'invitations', { ids: [id] }, 409, admin);
  await post(url, 'worker/claim', { id }, 200, token);
  await post(url, 'nodes/' + id + '/revoke', {}, 401, token);
  await post(url, 'nodes/' + id + '/revoke', {}, 200, admin);
  assert.equal(stored(), undefined);
  await post(url, 'worker/claim', { id }, 401, token);
});
